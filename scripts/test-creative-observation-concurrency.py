#!/usr/bin/env python3
"""Two-session concurrency test on the dedicated, disposable CI DB only."""
import json
import os
from pathlib import Path
import select
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
# Fail closed: do not accept arbitrary URLs, hosts, databases or roles.
if (os.environ.get("PGHOST"), os.environ.get("PGPORT"), os.environ.get("PGDATABASE"), os.environ.get("PGUSER")) != (
    "127.0.0.1", "5432", "creative_observation_test", "postgres"
):
    raise SystemExit("dedicated disposable CI database required")
if any(os.environ.get(key) for key in ("PGSERVICE", "PGSERVICEFILE", "PGHOSTADDR", "PGOPTIONS")):
    raise SystemExit("unexpected PostgreSQL connection override")
ENV = {**os.environ, "PGCONNECT_TIMEOUT": "5"}
CMD = ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"]
OLD = "00000000-0000-4000-8000-000000000001"
NEW = "00000000-0000-4000-8000-000000000002"
REG = "crm_private.meta_ad_account_identity"
FACT = "crm_private.marketing_creative_observation_facts"
EPOCH = "'2020-01-01T00:00:00Z'::timestamptz"
SETUP = ROOT / "specs/marketing-hub/setup-creative-observation-concurrency.sql"

def sql(query, name="creative-test-control"):
    r = subprocess.run(CMD + ["-c", query], env={**ENV, "PGAPPNAME": name},
                       capture_output=True, text=True, timeout=12, check=True)
    return r.stdout.strip()

def async_sql(query, name):
    return subprocess.Popen(CMD + ["-c", "set statement_timeout='10s'; " + query],
                            env={**ENV, "PGAPPNAME": name},
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

class Session:
    def __init__(self, name):
        # Binary, unbuffered output avoids select() missing a buffered marker.
        self.p = subprocess.Popen(CMD, env={**ENV, "PGAPPNAME": name},
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, bufsize=0)
        self.pending = b""
    def run(self, query):
        self.p.stdin.write((query + ";\n\\echo fixture_ready\n").encode())
        self.p.stdin.flush()
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            while b"\n" in self.pending:
                line, self.pending = self.pending.split(b"\n", 1)
                if line == b"fixture_ready":
                    return
            ready, _, _ = select.select([self.p.stdout], [], [], max(0, deadline-time.monotonic()))
            if not ready:
                break
            chunk = os.read(self.p.stdout.fileno(), 4096)
            if not chunk:
                raise AssertionError("fixture session exited: " + self.p.stderr.read().decode())
            self.pending += chunk
        raise AssertionError("fixture session did not reach marker")
    def close(self):
        if self.p.poll() is None:
            self.p.terminate()
        self.p.communicate(timeout=5)

def wait_blocked(proc, name):
    # Verify the actual lock wait, not merely elapsed time.
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise AssertionError("contender exited before registry lock wait")
        if sql("select count(*) from pg_stat_activity where application_name='" + name +
               "' and wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0") == "1":
            return
        time.sleep(.05)
    raise AssertionError("contender never waited on a PostgreSQL lock")

def store(artist, ad="201"):
    return """select crm_private.store_marketing_creative_observation_candidate(
      jsonb_build_object('version',1,'account_id','act_101','timezone','UTC','ad_id','""" + ad + """',
      'since',floor(extract(epoch from now()-interval '1 hour'))::bigint,
      'until',floor(extract(epoch from now()-interval '5 minutes'))::bigint,
      'observed_at',to_char((now()-interval '2 minutes') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'history_complete',false,'facts',jsonb_build_array(jsonb_build_object(
      'source','meta_activity','event_type','update_ad_creative',
      'at',to_char((now()-interval '10 minutes') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'attempt_started_at',null,'detail','unrecognized','old_creative_id',null,'new_creative_id',null))),
      'act_101',""" + EPOCH + ",'" + artist + "'::uuid)"

def finish(proc, success):
    out, err = proc.communicate(timeout=12)
    if success:
        assert proc.returncode == 0, err
    else:
        assert proc.returncode != 0 and "unverified or changed observation identity" in err, (out, err)
    return out.strip()

# Setup fails closed if the database is not empty; no cleanup of unrelated data.
subprocess.run(CMD + ["-f", str(SETUP)], env=ENV, check=True, timeout=15)
holder = Session("creative-test-holder")
contender = None
try:
    # Rebind first, while the stale writer is waiting on the registry row.
    holder.run("begin; set local statement_timeout='10s'; update " + REG +
               " set artist_id='" + NEW + "' where ad_account_id='101'")
    contender = async_sql("set role service_role; " + store(OLD), "creative-test-stale-writer")
    wait_blocked(contender, "creative-test-stale-writer")
    holder.run("commit")
    finish(contender, False)
    assert sql("select count(*) from " + FACT) == "0"
    assert sql("select artist_id from " + REG + " where ad_account_id='101'") == NEW
    print("Concurrent rebind first: stale writer blocked then rejected")

    # Store first, then rebind. Writer owns the registry row through commit.
    holder.run("begin; set local statement_timeout='10s'; set local role service_role; " + store(NEW))
    contender = async_sql("update " + REG + " set artist_id='" + OLD +
                          "',verified_at=now() where ad_account_id='101'", "creative-test-rebind")
    wait_blocked(contender, "creative-test-rebind")
    holder.run("commit")
    finish(contender, True)
    assert sql("select artist_id from " + FACT) == NEW
    assert sql("select artist_id from " + REG + " where ad_account_id='101'") == OLD
    assert sql("select count(*) from " + FACT + " f join " + REG +
               " r on f.artist_id=r.artist_id and f.ad_account_id=r.ad_account_id and f.verified_at=r.verified_at") == "0"
    print("Concurrent store first: rebind waits, old fact not in new scope")

    # Two expired rows; one is held by another transaction. Maintenance must
    # skip it, never block or accidentally remove the current observation.
    sql("insert into " + FACT + " select '" + OLD + "'::uuid,'102'," + EPOCH +
        """,'UTC',a,'meta_activity','update_ad_creative',now()-interval '100 days',
        null,'unrecognized',null,null,now()-interval '99 days',now()-interval '2 days'
        from unnest(array['301','302']) a""")
    holder.run("begin; set local statement_timeout='10s'; select ad_id from " + FACT + " where ad_id='301' for update")
    r = json.loads(sql("set role service_role; select crm_private.marketing_creative_observation_retention_candidate(200,false)"))
    assert r["processed"] == 1 and not r["batch_full"], r
    assert sql("select string_agg(ad_id,',' order by ad_id) from " + FACT) == "201,301"
    holder.run("commit")
    r = json.loads(sql("set role service_role; select crm_private.marketing_creative_observation_retention_candidate(200,false)"))
    assert r["processed"] == 1
    assert sql("select string_agg(ad_id,',' order by ad_id) from " + FACT) == "201"
    print("Concurrent cleanup: skipped locked row, deleted only eligible rows")
finally:
    if contender is not None and contender.poll() is None:
        contender.terminate()
        contender.communicate(timeout=5)
    holder.close()
    # The GitHub service is disposable and destroyed after the job. Do not
    # drop schemas/roles here; setup guard refuses reuse of a nonempty DB.
