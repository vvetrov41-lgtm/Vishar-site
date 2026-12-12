"""Offline D1 SQL candidate; no deployment, binding, or real data.
Worker must use validateMuseBatch, trusted server scope and prepared D1 batch().
SQLite here emulates its atomic statement batch, not the remote D1 runtime.
"""
import copy
import json
import sqlite3
import tempfile
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

SCHEMA = """
CREATE TABLE receipts (
  provider TEXT NOT NULL, artist TEXT NOT NULL, account TEXT NOT NULL,
  batch_id TEXT NOT NULL, receipt_id TEXT NOT NULL UNIQUE,
  canonical TEXT NOT NULL CHECK(json_valid(canonical)),
  PRIMARY KEY(provider,artist,account,batch_id)
) STRICT;
CREATE TABLE facts (
  provider TEXT NOT NULL, artist TEXT NOT NULL, account TEXT NOT NULL,
  source TEXT NOT NULL, coverage TEXT NOT NULL, period_start TEXT NOT NULL,
  period_end TEXT NOT NULL, timezone TEXT NOT NULL, metric TEXT NOT NULL,
  definition_id TEXT NOT NULL, unit TEXT NOT NULL,
  receipt_id TEXT NOT NULL REFERENCES receipts(receipt_id), payload TEXT NOT NULL,
  CHECK(period_start < period_end), CHECK(json_valid(payload)),
  PRIMARY KEY(provider,artist,account,source,coverage,period_start,period_end,
              timezone,metric,definition_id,unit)
) STRICT;
-- Offline conservative pin: reject remapping while prior receipts remain.
CREATE TRIGGER reject_rebound_receipt BEFORE INSERT ON receipts
WHEN EXISTS(SELECT 1 FROM receipts r WHERE r.provider=NEW.provider
 AND r.artist=NEW.artist
 AND ((r.account<>NEW.account AND json_extract(r.canonical,'$.account_ref')=json_extract(NEW.canonical,'$.account_ref'))
 OR (r.account=NEW.account AND json_extract(r.canonical,'$.account_ref')<>json_extract(NEW.canonical,'$.account_ref'))))
BEGIN SELECT RAISE(ABORT,'muse_batch_conflict'); END;
CREATE TRIGGER reject_changed_receipt BEFORE INSERT ON receipts
WHEN EXISTS(SELECT 1 FROM receipts r WHERE r.provider=NEW.provider
 AND r.artist=NEW.artist AND r.account=NEW.account AND r.batch_id=NEW.batch_id
 AND r.canonical<>NEW.canonical)
BEGIN SELECT RAISE(ABORT,'muse_batch_conflict'); END;
CREATE TRIGGER reject_overlap BEFORE INSERT ON facts
WHEN EXISTS(SELECT 1 FROM facts f WHERE f.provider=NEW.provider
 AND f.artist=NEW.artist AND f.account=NEW.account AND f.source=NEW.source
 AND f.coverage=NEW.coverage AND f.timezone=NEW.timezone AND f.metric=NEW.metric
 AND f.definition_id=NEW.definition_id AND f.unit=NEW.unit
 AND f.period_start<NEW.period_end AND f.period_end>NEW.period_start)
BEGIN SELECT RAISE(ABORT,'muse_observation_conflict'); END;
CREATE TRIGGER materialize_receipt AFTER INSERT ON receipts
BEGIN
 INSERT INTO facts SELECT NEW.provider,NEW.artist,NEW.account,
 json_extract(NEW.canonical,'$.source_surface'),json_extract(NEW.canonical,'$.coverage'),
 json_extract(NEW.canonical,'$.period_start'),json_extract(NEW.canonical,'$.period_end'),
 json_extract(NEW.canonical,'$.timezone'),json_extract(o.value,'$.metric'),
 json_extract(o.value,'$.definition_id'),json_extract(o.value,'$.unit'),NEW.receipt_id,o.value
 FROM json_each(NEW.canonical,'$.observations') o;
END;
"""
INSERT = """INSERT INTO receipts VALUES (?,?,?,?,?,?)
 ON CONFLICT(provider,artist,account,batch_id) DO NOTHING RETURNING receipt_id"""
READ = """SELECT receipt_id,canonical FROM receipts
 WHERE provider=? AND artist=? AND account=? AND batch_id=?"""


def admit(db, scope, batch, *, proposal=None):
    # Local harness only: input is already normalized by the actual JS validator.
    # Production sends INSERT and READ together in one D1 batch, without BEGIN.
    canonical = json.dumps(batch, separators=(',', ':'), ensure_ascii=False)
    key = (*scope, batch['batch_id'])
    proposal = proposal or str(uuid.uuid4())
    db.execute('BEGIN IMMEDIATE')
    try:
        created = db.execute(INSERT, (*key, proposal, canonical)).fetchall()
        saved = db.execute(READ, key).fetchone()
        if not saved or saved[1] != canonical:
            raise RuntimeError('unverified receipt')
        db.commit()
        return (201 if created else 200, saved[0])
    except sqlite3.IntegrityError as error:
        db.rollback()
        if str(error) in ('muse_batch_conflict', 'muse_observation_conflict'):
            return (409, None)
        raise
    except BaseException:
        db.rollback()
        raise


def connect(path):
    db = sqlite3.connect(path, isolation_level=None, timeout=5)
    db.execute('PRAGMA foreign_keys=ON')
    return db


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = str(Path(self.temp.name) / 'synthetic.db')
        self.db = connect(self.path)
        self.db.executescript(SCHEMA)
        self.scope = ('muse', 'synthetic-artist', 'synthetic-account')
        self.batch = dict(v=1,batch_id='synthetic-a',account_ref='pilot-ig',
            period_start='2026-11-29',period_end='2026-12-06',timezone='Europe/London',
            source_surface='instagram_insights',coverage='all_distribution',
            observed_at='2026-12-06T17:00:00.000Z',observations=[
                dict(metric='accounts_reached',definition_id='reach-v1',unit='count',status='unavailable',value=None,reason='not_shown',evidence_ref=None),
                dict(metric='views',definition_id='views-v1',unit='count',status='observed',value=0,reason=None,evidence_ref='sha256:'+'a'*64)])

    def tearDown(self):
        self.db.close()
        self.temp.cleanup()

    def counts(self):
        return tuple(self.db.execute('SELECT count(*) FROM '+t).fetchone()[0] for t in ('receipts','facts'))

    def test_replay_persists_receipt_and_null_zero(self):
        status, rid = admit(self.db,self.scope,self.batch)
        self.assertEqual(status,201)
        self.db.close()
        self.db = connect(self.path)
        self.assertEqual(admit(self.db,self.scope,self.batch),(200,rid))
        self.assertEqual(admit(self.db,self.scope,self.batch,proposal=rid),(200,rid))
        self.assertEqual(self.counts(),(1,2))
        self.assertEqual(self.db.execute("SELECT json_extract(payload,'$.value') FROM facts ORDER BY metric").fetchall(),[(None,),(0,)])

    def test_changed_batch_and_overlap(self):
        self.assertEqual(admit(self.db,self.scope,self.batch)[0],201)
        changed=copy.deepcopy(self.batch)
        changed['observations'][1]['value']=1
        self.assertEqual(admit(self.db,self.scope,changed),(409,None))
        changed.update(batch_id='synthetic-b',period_start='2026-11-30',period_end='2026-12-07')
        self.assertEqual(admit(self.db,self.scope,changed),(409,None))
        self.assertEqual(self.counts(),(1,2))

    def test_adjacent_and_scope_isolation(self):
        self.assertEqual(admit(self.db,self.scope,self.batch)[0],201)
        self.assertEqual(admit(self.db,('muse','other-artist','other-account'),self.batch)[0],201)
        adjacent=copy.deepcopy(self.batch)
        adjacent.update(batch_id='synthetic-b',period_start='2026-12-06',period_end='2026-12-13')
        self.assertEqual(admit(self.db,self.scope,adjacent)[0],201)
        self.assertEqual(self.counts(),(3,6))

    def test_rebinding_rejected_while_receipts_retained(self):
        status, rid = admit(self.db,self.scope,self.batch)
        self.assertEqual(status,201)
        rebound = ('muse','synthetic-artist','new-storage-alias')
        self.assertEqual(admit(self.db,rebound,self.batch),(409,None))
        new_batch = {**self.batch,'batch_id':'new-id'}
        self.assertEqual(admit(self.db,rebound,new_batch),(409,None))
        reverse = {**new_batch,'account_ref':'other-wire-account'}
        self.assertEqual(admit(self.db,self.scope,reverse),(409,None))
        self.assertEqual(admit(self.db,self.scope,self.batch),(200,rid))
        self.assertEqual(self.counts(),(1,2))
        self.assertEqual(admit(self.db,rebound,reverse)[0],201)
        self.assertEqual(self.counts(),(2,4))

    def test_concurrent_first_binding_conflict(self):
        barrier = Barrier(2)
        def writer(alias):
            db = connect(self.path)
            try:
                barrier.wait(timeout=5)
                return admit(db,('muse','synthetic-artist',alias),self.batch)
            finally:
                db.close()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(writer,['alias-a','alias-b']))
        self.assertEqual(sorted(s for s,_ in results),[201,409])
        self.assertEqual(self.counts(),(1,2))
        self.assertEqual(self.db.execute('PRAGMA foreign_key_check').fetchall(),[])

    def test_atomic_failure_after_first_fact(self):
        self.db.executescript("CREATE TRIGGER inject_failure BEFORE INSERT ON facts WHEN NEW.metric='views' BEGIN SELECT RAISE(ABORT,'synthetic fault'); END;")
        with self.assertRaises(sqlite3.IntegrityError):
            admit(self.db,self.scope,self.batch)
        self.assertEqual(self.counts(),(0,0))
        self.db.execute('DROP TRIGGER inject_failure')
        self.assertEqual(admit(self.db,self.scope,self.batch)[0],201)
        self.assertEqual(self.counts(),(1,2))

    def parallel(self,batches):
        barrier=Barrier(len(batches))
        def writer(batch):
            db=connect(self.path)
            try:
                barrier.wait(timeout=5)
                return admit(db,self.scope,batch)
            finally:
                db.close()
        with ThreadPoolExecutor(max_workers=len(batches)) as pool:
            return list(pool.map(writer,batches))

    def test_concurrent_replay_same_receipt(self):
        results=self.parallel([self.batch]*8)
        self.assertEqual(sorted(s for s,_ in results),[200]*7+[201])
        self.assertEqual(len({r for _,r in results}),1)
        self.assertEqual(self.counts(),(1,2))

    def test_concurrent_conflicting_batches(self):
        results=self.parallel([{**self.batch,'batch_id':f'synthetic-{i}'} for i in range(8)])
        self.assertEqual(sorted(s for s,_ in results),[201]+[409]*7)
        self.assertEqual(self.counts(),(1,2))
        self.assertEqual(self.db.execute('PRAGMA foreign_key_check').fetchall(),[])


if __name__ == '__main__':
    unittest.main(verbosity=2)
