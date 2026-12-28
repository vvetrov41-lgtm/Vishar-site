#!/usr/bin/env python3
"""Two real connections against private arrival issuance. Synthetic rows only.

It commits fixtures, so it runs only on a disposable local database reached over a
Unix socket, whose name starts with "arrival_race":
  PGHOST=/path/to/socket PGUSER=postgres PGDATABASE=arrival_race python3 <this file>
"""
import os, select, subprocess, time

if not os.environ.get("PGHOST", "").startswith("/") or not os.environ.get("PGDATABASE", "").startswith("arrival_race"):
    raise SystemExit("disposable local database required")
CMD = ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"]
A = "a1111111-1111-4111-8111-111111111111"
C, P = "f4290001-0000-4000-8000-000000000001", "f4290002-0000-4000-8000-000000000001"
V = [f"f429010{n}-0000-4000-8000-000000000001" for n in range(1, 6)]


def sql(q):
    p = subprocess.run(CMD, input=q, text=True, capture_output=True, timeout=20)
    if p.returncode:
        raise RuntimeError(p.stderr)
    return p.stdout.strip()


def check(actual, expected, name):
    if actual != expected:
        raise SystemExit(f"FAIL {name}: {actual!r}, expected {expected!r}")
    print("PASS", name, flush=True)


class Connection:
    def __init__(self, name):
        self.name, self.buf = name, b""
        self.p = subprocess.Popen(CMD, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=0)
        self.run(f"set application_name='{name}'; set statement_timeout='15s';")

    def send(self, q):
        self.p.stdin.write((q + "\n\\echo race_marker\n").encode())

    def read(self):
        deadline = time.monotonic() + 20
        while b"race_marker\n" not in self.buf:
            ready, _, _ = select.select([self.p.stdout], [], [], max(0, deadline - time.monotonic()))
            chunk = os.read(self.p.stdout.fileno(), 4096) if ready else b""
            if not chunk:
                raise SystemExit(f"FAIL {self.name}: {self.buf.decode()}")
            self.buf += chunk
        out, self.buf = self.buf.split(b"race_marker\n", 1)
        return out.decode().strip()

    def run(self, q):
        self.send(q)
        return self.read()

    def blocked(self):
        for _ in range(100):
            if sql(f"select count(*) from pg_stat_activity where application_name='{self.name}' and cardinality(pg_blocking_pids(pid))>0") == "1":
                return
            time.sleep(0.05)
        raise SystemExit(f"FAIL {self.name}: did not wait for the visit lock")


def issue(*visits):
    ids = ",".join(f"'{v}'" for v in visits)
    return f"select coalesce(right(crm_private.issue_private_arrival_link('{A}',array[{ids}]::uuid[]),64),'none');"


def opens(token):
    return sql(f"""select set_config('request.jwt.claims','{{"role":"service_role"}}',false) \\g /dev/null
select count(*) from crm_private.private_arrival_capabilities where token_hash=encode(extensions.digest('{token}','sha256'),'hex');
do $$ begin perform public.service_resolve_private_arrival_guide('{token}'); raise notice 'open';
exception when insufficient_privilege then create temporary table refused(); end $$;
select case when to_regclass('pg_temp.refused') is null then 'open' else 'refused' end;""").split("\n")[-1]


def move(v):
    return (f"update public.sessions set start_at=start_at+interval '1 hour',end_at=end_at+interval '1 hour',"
            f"calendar_version=calendar_version+1 where id='{v}';")


sql(f"""begin;
insert into public.clients(id,full_name,email,preferred_contact) values ('{C}','Synthetic Race','arrival-race@example.test','Email');
insert into public.projects(id,client_id,artist_id,title) values ('{P}','{C}','{A}','Synthetic race');
insert into crm_private.private_arrival_settings(artist_id,link_base_url,enabled)
  values ('{A}','https://booking.example.test/appointments/arrival/',true);
update crm_private.private_arrival_settings set content_version=1;
alter table crm_private.private_arrival_settings disable trigger private_arrival_settings_guard;
update crm_private.private_arrival_settings set cutover_at=now()-interval '1 day',legacy_cutoff_at=now()+interval '60 days';
alter table crm_private.private_arrival_settings enable trigger private_arrival_settings_guard;
insert into public.sessions(id,artist_id,client_id,project_id,appointment_type,status,start_at,end_at)
select v::uuid,'{A}','{C}','{P}','tattoo_session','confirmed',date_trunc('day',now())+n*interval '3 days'+interval '40 days 11 hours',
  date_trunc('day',now())+n*interval '3 days'+interval '40 days 12 hours'
from unnest(array[{",".join(f"'{v}'" for v in V)}]) with ordinality x(v,n);
commit;""")
one, two = Connection("arrival-race-one"), Connection("arrival-race-two")

# A reschedule in progress: issuance waits, then binds the version it checked.
one.run("begin;" + move(V[0]))
two.send(issue(V[1], V[0]))
two.blocked()
one.run("commit;")
token = two.read()
check(opens(token), "open", "issuance waits for a reschedule and binds the new version")

# Issuance first: the reschedule waits, then closes the link it could not have seen.
token = one.run("begin;" + issue(V[1], V[2]))
two.send(move(V[2]))
two.blocked()
one.run("commit;")
two.read()
check(opens(token), "refused", "a reschedule behind an issuance closes the new link")

# Delete behind an issuance.
token = one.run("begin;" + issue(V[1], V[3]))
two.send(f"delete from public.sessions where id='{V[3]}';")
two.blocked()
one.run("commit;")
two.read()
check(opens(token), "refused", "a delete behind an issuance closes the group link")

# Two issuers at the last free place, in opposite order: one link, no deadlock.
sql("".join(issue(V[4]) for _ in range(11)))
first = one.run("begin;" + issue(V[4], V[1]))
two.send(issue(V[1], V[4]))
two.blocked()
one.run("commit;")
check((opens(first), two.read()), ("open", "none"), "two issuers cannot pass the bound together")

# Switch-off while an issuance is still uncommitted, then on again.
token = one.run("begin;" + issue(V[0]))
sql("update crm_private.private_arrival_settings set enabled=false; update crm_private.private_arrival_settings set enabled=true;")
one.run("commit;")
check(opens(token), "refused", "a link issued across a switch-off stays dead after it is on again")
check(opens(first), "refused", "and so does an older one")
