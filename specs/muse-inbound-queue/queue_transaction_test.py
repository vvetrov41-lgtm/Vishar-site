"""Offline SQLite proof of transaction invariants, not a production database adapter."""
import sqlite3
import unittest

SCHEMA = """
CREATE TABLE checkpoint (
 artist TEXT NOT NULL, account_generation TEXT NOT NULL, channel TEXT NOT NULL,
 cursor TEXT NOT NULL, page TEXT NOT NULL, revision INTEGER NOT NULL,
 lease_epoch INTEGER NOT NULL,
 PRIMARY KEY (artist, account_generation, channel)
);
CREATE TABLE inbound_ref (
 artist TEXT NOT NULL, account_generation TEXT NOT NULL, channel TEXT NOT NULL,
 message_id TEXT NOT NULL, thread_id TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending_review' CHECK(state='pending_review'),
 PRIMARY KEY (artist, account_generation, channel, message_id),
 FOREIGN KEY (artist, account_generation, channel)
 REFERENCES checkpoint (artist, account_generation, channel)
);
"""
WHERE = "artist=? AND account_generation=? AND channel=?"


class Conflict(Exception):
    pass


def commit_page(db, scope, expected, next_checkpoint, refs, fail_before_checkpoint=False):
    # scope and lease must come from an authorized server, not from Muse or a caller.
    # The fixture assumes already validated provider IDs and page transition.
    db.execute("BEGIN IMMEDIATE")
    try:
        current = db.execute("SELECT cursor,page,revision,lease_epoch FROM checkpoint WHERE " + WHERE, scope).fetchone()
        if current != expected:
            raise Conflict("stale_or_unknown_scope")
        for message, thread in refs:
            old = db.execute("SELECT thread_id FROM inbound_ref WHERE " + WHERE + " AND message_id=?", (*scope, message)).fetchone()
            if old is not None and old != (thread,):
                raise Conflict("thread_conflict")
            if old is None:
                db.execute("INSERT INTO inbound_ref (artist,account_generation,channel,message_id,thread_id) VALUES (?,?,?,?,?)", (*scope, message, thread))
        if fail_before_checkpoint:
            raise RuntimeError("synthetic_failure")
        changed = db.execute("UPDATE checkpoint SET cursor=?,page=?,revision=revision+1 WHERE " + WHERE + " AND cursor=? AND page=? AND revision=? AND lease_epoch=?", (*next_checkpoint, *scope, *expected)).rowcount
        if changed != 1:
            raise Conflict("checkpoint_changed")
        db.commit()
    except Exception:
        db.rollback()
        raise


class QueueTransactionTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:", isolation_level=None)
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript(SCHEMA)
        self.a = ("artist-a", "account-v1", "gmail")
        self.start = ("100", "", 0, 1)
        self.seed(self.a)

    def tearDown(self):
        self.db.close()

    def seed(self, scope):
        self.db.execute("INSERT INTO checkpoint VALUES (?,?,?,?,?,?,?)", (*scope, *self.start))

    def checkpoint(self, scope=None):
        return self.db.execute("SELECT cursor,page,revision,lease_epoch FROM checkpoint WHERE " + WHERE, scope or self.a).fetchone()

    def count(self):
        return self.db.execute("SELECT count(*) FROM inbound_ref").fetchone()[0]

    def test_page_commit_and_pending_visibility(self):
        commit_page(self.db, self.a, self.start, ("100", "next"), [("m1", "t1")])
        self.assertEqual(self.checkpoint(), ("100", "next", 1, 1))
        self.assertEqual(self.db.execute("SELECT state FROM inbound_ref").fetchone(), ("pending_review",))

    def test_duplicate_across_pages_is_one_row(self):
        commit_page(self.db, self.a, self.start, ("100", "next"), [("m1", "t1"), ("m1", "t1")])
        commit_page(self.db, self.a, self.checkpoint(), ("200", ""), [("m1", "t1")])
        self.assertEqual(self.count(), 1)
        self.assertEqual(self.checkpoint(), ("200", "", 2, 1))

    def test_conflict_rolls_back_entire_page(self):
        commit_page(self.db, self.a, self.start, ("100", "next"), [("m1", "t1")])
        before = self.checkpoint()
        with self.assertRaises(Conflict):
            commit_page(self.db, self.a, before, ("200", ""), [("m2", "t2"), ("m1", "other")])
        self.assertEqual(self.count(), 1)
        self.assertEqual(self.checkpoint(), before)

    def test_failure_before_checkpoint_rolls_back_and_retry_works(self):
        with self.assertRaises(RuntimeError):
            commit_page(self.db, self.a, self.start, ("200", ""), [("m1", "t1")], True)
        self.assertEqual(self.count(), 0)
        self.assertEqual(self.checkpoint(), self.start)
        commit_page(self.db, self.a, self.start, ("200", ""), [("m1", "t1")])
        self.assertEqual(self.count(), 1)

    def test_lost_ack_and_stale_retry(self):
        commit_page(self.db, self.a, self.start, ("200", ""), [("m1", "t1")])
        with self.assertRaises(Conflict):
            commit_page(self.db, self.a, self.start, ("300", ""), [("m2", "t2")])
        self.assertEqual(self.count(), 1)
        self.assertEqual(self.checkpoint(), ("200", "", 1, 1))

    def test_stale_lease_is_fenced(self):
        self.db.execute("UPDATE checkpoint SET lease_epoch=2 WHERE " + WHERE, self.a)
        with self.assertRaises(Conflict):
            commit_page(self.db, self.a, self.start, ("200", ""), [("m1", "t1")])
        self.assertEqual(self.count(), 0)
        commit_page(self.db, self.a, self.checkpoint(), ("200", ""), [("m1", "t1")])
        self.assertEqual(self.count(), 1)

    def test_ids_are_scoped_by_artist_account_generation_and_channel(self):
        scopes = [self.a, ("artist-b", "account-v1", "gmail"), ("artist-a", "account-v2", "gmail"), ("artist-a", "account-v1", "instagram")]
        for scope in scopes[1:]:
            self.seed(scope)
        for scope in scopes:
            commit_page(self.db, scope, self.start, ("200", ""), [("m1", "t1")])
        self.assertEqual(self.count(), 4)

    def test_unknown_scope_rejected_without_creating_it(self):
        with self.assertRaises(Conflict):
            commit_page(self.db, ("unknown", "account-v1", "gmail"), self.start, ("200", ""), [("m1", "t1")])
        self.assertEqual(self.count(), 0)


if __name__ == "__main__":
    unittest.main()
