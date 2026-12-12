"""Synthetic SQLite transaction candidate, NOT a migration or production adapter.
Run: python3 specs/marketing-hub/muse-observation-storage.test.py
Only validated, normalized batches and server-owned scope enter admit().
"""
import copy
import json
import sqlite3
import unittest

SCHEMA = """
CREATE TABLE receipts (
  provider TEXT NOT NULL, artist TEXT NOT NULL, account TEXT NOT NULL,
  batch_id TEXT NOT NULL, canonical TEXT NOT NULL,
  PRIMARY KEY (provider, artist, account, batch_id)
);
CREATE TABLE observations (
  provider TEXT NOT NULL, artist TEXT NOT NULL, account TEXT NOT NULL,
  source TEXT NOT NULL, coverage TEXT NOT NULL, period_start TEXT NOT NULL,
  period_end TEXT NOT NULL, timezone TEXT NOT NULL, metric TEXT NOT NULL,
  definition_id TEXT NOT NULL, unit TEXT NOT NULL, batch_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (provider, artist, account, source, coverage, period_start,
               period_end, timezone, metric, definition_id, unit),
  FOREIGN KEY (provider, artist, account, batch_id)
    REFERENCES receipts(provider, artist, account, batch_id)
);
"""


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def admit(db, scope, batch, *, inject_failure=False):
    """One transaction. No implicit revision or overwrite; any overlap rejects all."""
    batch = copy.deepcopy(batch)
    batch["observations"].sort(key=lambda o: o["metric"])
    key = (*scope, batch["batch_id"])
    payload = canonical(batch)
    db.execute("BEGIN IMMEDIATE")
    try:
        existing = db.execute(
            "SELECT canonical FROM receipts WHERE provider=? AND artist=? AND account=? AND batch_id=?", key
        ).fetchone()
        if existing:
            db.rollback()
            return (200, "duplicate") if existing[0] == payload else (409, "batch-conflict")
        # Even separately authorized weekly windows must not overlap for the
        # same logical metric. Half-open civil periods permit adjacent weeks.
        for obs in batch["observations"]:
            overlap = db.execute(
                """SELECT 1 FROM observations WHERE provider=? AND artist=? AND account=?
                   AND source=? AND coverage=? AND timezone=? AND metric=?
                   AND definition_id=? AND unit=? AND period_start<? AND period_end>? LIMIT 1""",
                (*scope, batch["source_surface"], batch["coverage"], batch["timezone"],
                 obs["metric"], obs["definition_id"], obs["unit"], batch["period_end"], batch["period_start"])
            ).fetchone()
            if overlap:
                db.rollback()
                return (409, "observation-conflict")
        db.execute("INSERT INTO receipts VALUES (?,?,?,?,?)", (*key, payload))
        for index, obs in enumerate(batch["observations"]):
            logical = (*scope, batch["source_surface"], batch["coverage"],
                       batch["period_start"], batch["period_end"], batch["timezone"],
                       obs["metric"], obs["definition_id"], obs["unit"])
            db.execute("INSERT INTO observations VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                       (*logical, batch["batch_id"], canonical(obs)))
            if inject_failure and index == 0:
                raise RuntimeError("synthetic transaction failure")
        db.commit()
        return (201, "accepted")
    except sqlite3.IntegrityError as exc:
        db.rollback()
        if exc.sqlite_errorname in ("SQLITE_CONSTRAINT_PRIMARYKEY", "SQLITE_CONSTRAINT_UNIQUE"):
            return (409, "observation-conflict")
        raise
    except BaseException:
        db.rollback()
        raise


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:", isolation_level=None)
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript(SCHEMA)
        self.scope = ("muse", "synthetic-artist-a", "synthetic-account-a")
        self.batch = dict(batch_id="synthetic-a", source_surface="instagram_insights",
                          coverage="all_distribution", period_start="2026-11-29",
                          period_end="2026-12-06", timezone="Europe/London",
                          observed_at="2026-12-06T17:00:00.000Z", observations=[
                              dict(metric="views", definition_id="views-v1", unit="count", status="observed", value=100),
                              dict(metric="accounts_reached", definition_id="reach-v1", unit="count", status="unavailable", value=None)])

    def tearDown(self):
        self.db.close()

    def counts(self):
        return tuple(self.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
                     for table in ("receipts", "observations"))

    def seed(self):
        self.assertEqual(admit(self.db, self.scope, self.batch), (201, "accepted"))
        self.assertEqual(self.counts(), (1, 2))

    def second(self):
        b = copy.deepcopy(self.batch)
        b["batch_id"] = "synthetic-b"
        return b

    def test_replay_reordered(self):
        self.seed()
        b = copy.deepcopy(self.batch)
        b["observations"].reverse()
        self.assertEqual(admit(self.db, self.scope, b), (200, "duplicate"))
        self.assertEqual(self.counts(), (1, 2))

    def test_same_batch_changed(self):
        self.seed()
        b = copy.deepcopy(self.batch)
        b["observations"][0]["value"] = 101
        self.assertEqual(admit(self.db, self.scope, b), (409, "batch-conflict"))
        self.assertEqual(self.counts(), (1, 2))

    def test_different_batch_same_facts(self):
        self.seed()
        self.assertEqual(admit(self.db, self.scope, self.second()), (409, "observation-conflict"))
        self.assertEqual(self.counts(), (1, 2))

    def test_new_timestamp_and_changed_value_do_not_escape_key(self):
        self.seed()
        b = self.second()
        b["observed_at"] = "2026-12-06T18:00:00.000Z"
        b["observations"][0]["value"] = 101
        self.assertEqual(admit(self.db, self.scope, b), (409, "observation-conflict"))
        self.assertEqual(self.counts(), (1, 2))

    def test_unavailable_to_observed_requires_explicit_revision(self):
        self.seed()
        b = self.second()
        b["observations"][1].update(status="observed", value=0)
        self.assertEqual(admit(self.db, self.scope, b), (409, "observation-conflict"))
        self.assertEqual(self.counts(), (1, 2))

    def test_partial_overlap_rolls_back_new_metric_and_receipt(self):
        self.seed()
        b = self.second()
        # Sorts before views; first insert succeeds, second collides.
        b["observations"][1].update(metric="content_interactions", definition_id="interactions-v1")
        self.assertEqual(admit(self.db, self.scope, b), (409, "observation-conflict"))
        self.assertEqual(self.counts(), (1, 2))
        self.assertEqual(self.db.execute("SELECT count(*) FROM observations WHERE metric='content_interactions'").fetchone()[0], 0)

    def test_failure_after_first_insert_rolls_back_and_retry_succeeds(self):
        with self.assertRaises(RuntimeError):
            admit(self.db, self.scope, self.batch, inject_failure=True)
        self.assertEqual(self.counts(), (0, 0))
        self.seed()

    def test_distinct_server_scope_and_period(self):
        self.seed()
        self.assertEqual(admit(self.db, ("muse", "synthetic-artist-b", "synthetic-account-b"), self.batch), (201, "accepted"))
        b = self.second()
        b.update(period_start="2026-12-06", period_end="2026-12-13")
        self.assertEqual(admit(self.db, self.scope, b), (201, "accepted"))
        self.assertEqual(self.counts(), (3, 6))

    def test_overlapping_week_rejected_atomically(self):
        self.seed()
        b = self.second()
        b.update(period_start="2026-11-30", period_end="2026-12-07")
        self.assertEqual(admit(self.db, self.scope, b), (409, "observation-conflict"))
        self.assertEqual(self.counts(), (1, 2))

    def test_collision_preserves_original_bytes(self):
        self.seed()
        before = self.db.execute("SELECT * FROM observations ORDER BY metric").fetchall()
        b = self.second()
        b["observations"][0]["value"] = 999
        self.assertEqual(admit(self.db, self.scope, b), (409, "observation-conflict"))
        self.assertEqual(self.db.execute("SELECT * FROM observations ORDER BY metric").fetchall(), before)


if __name__ == "__main__":
    unittest.main(verbosity=2)
