#!/usr/bin/env python3
"""Generate the browser-only dormant SQL from the verified rollback fixture.

No database connection. Keep the earlier rollback fixture and its namespace
unchanged so historical tests cannot accidentally call installed functions.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'supabase/tests/1589_lifecycle_manual_cancel_candidate.sql'
LIMIT = 256
# The bounded dormant install: fail fast on writer locks, no API grant, and no
# transaction control (db push runs the file and its history row together).
HEADER = '''-- #1590 browser-only dormant migration. No plugin or reply-aware activation.
-- Release is prohibited until the "do not apply" marker below is resolved by a
-- reviewed decision. This header does not lift it.
-- DDL takes writer-blocking locks on automation_jobs, automation_rules, sessions
-- and artists: fail fast. supabase db push already runs this file and its history
-- row in one transaction, so no BEGIN/COMMIT here; apply it no other way.
set local lock_timeout = '2s';
set local statement_timeout = '15s';
'''
NO_GRANT = '-- No EXECUTE grant while dormant. The reviewed activation migration grants it.'
TRIGGERS = (
    ('automation_jobs', 'lifecycle_cancel_checkin_v1_fence'),
    ('sessions', 'lifecycle_schedule_generation_checkin_v1'),
    ('artists', 'lifecycle_timezone_generation_checkin_v1'),
    ('automation_jobs', 'zz_lifecycle_job_witness_checkin_v1'),
    ('automation_rules', 'zz_lifecycle_rule_witness_checkin_v1'),
)
def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('candidate drift: ' + old)
    return text.replace(old, new)

def render():
    source = SOURCE.read_text()
    sql = source[source.index('-- A session/purpose'):source.index('-- Candidate grant: exact registered')]
    for name, args in (
        ('cancel_pending_lifecycle_job_candidate','uuid,uuid,text'),
        ('lifecycle_cancel_operation_candidate','uuid,uuid,uuid,text,text,uuid,text'),
        ('lifecycle_cancel_bound_attempt_candidate','uuid,uuid,uuid,text,uuid,text,text,uuid,text'),
        ('lifecycle_cancel_bound_observation_candidate','uuid,uuid,uuid'),
    ):
        full = 'public.' + name
        sql = replace_once(sql, f'grant execute on function {full}({args}) to authenticated;', '')
        sql = sql.replace(full, 'crm_private.' + name)
    sql = sql.replace('public.lifecycle_cancel_admitted_candidate','public.manage_scheduled_checkin_cancellation')
    # Rename private objects and witness columns, not the original test fixture.
    sql = sql.replace('_candidate', '_checkin_v1')
    sql = replace_once(sql, 'generation between 1 and 9007199254740991', f'generation between 1 and {LIMIT}')
    sql = replace_once(sql, 'coalesce(current_a.generation,0)>=9007199254740991', f'coalesce(current_a.generation,0)>={LIMIT}')
    sql = replace_once(sql, "'schedule_generation',schedule_generation,", """'schedule_generation',schedule_generation,
   'activation_epoch',(select epoch from crm_private.checkin_browser_activation where singleton),""")
    gate = """create table crm_private.checkin_browser_activation (
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false,
 epoch bigint not null default 0 check(epoch>=0 and (not enabled or epoch>0))
);
alter table crm_private.checkin_browser_activation enable row level security;
revoke all on crm_private.checkin_browser_activation from public,anon,authenticated,service_role;
insert into crm_private.checkin_browser_activation(singleton) values(true);
"""
    sql = replace_once(sql, '-- A session/purpose decision', gate + '\n-- A session/purpose decision')
    old = """set search_path=pg_catalog,public,crm_private as $browser$
begin
 if coalesce(auth.jwt() ? 'client_id',false) then"""
    new = """set search_path=pg_catalog,public,crm_private as $browser$
declare active boolean;
begin
 if auth.uid() is null then raise exception 'operator sign-in required' using errcode='42501'; end if;
 if coalesce(auth.jwt() ? 'client_id',false) then"""
    sql = replace_once(sql, old, new)
    sql = replace_once(sql, """ end if;
 return crm_private.lifecycle_cancel_admitted_core_checkin_v1(
   '00000000-0000-0000-0000-000000000000'""", """ end if;
 -- A false, missing or concurrently changing gate must not touch the core.
 begin
   select enabled into active from crm_private.checkin_browser_activation
   where singleton for share nowait;
 exception when lock_not_available then
   return jsonb_build_object('outcome','unavailable');
 end;
 if active is distinct from true then return jsonb_build_object('outcome','unavailable'); end if;
 return crm_private.lifecycle_cancel_admitted_core_checkin_v1(
   '00000000-0000-0000-0000-000000000000'""")
    pairs = ',\n       '.join(f"('public.{table}'::regclass,'{trigger}')" for table,trigger in TRIGGERS)
    guard = """\n-- Initial migration is dormant. Future activation must enable ALL writer
-- triggers and backfill artist generations in the same reviewed transaction.
-- Disabling the RPC afterwards must NOT disable the writer fences.
""" + '\n'.join(f'alter table public.{table} disable trigger {trigger};' for table,trigger in TRIGGERS) + """
create function crm_private.guard_checkin_browser_activation() returns trigger
language plpgsql set search_path=pg_catalog,public,crm_private as $activation$
begin
 if tg_op<>'UPDATE' then
   raise exception 'activation singleton is immutable' using errcode='55000';
 end if;
 if new.enabled is not distinct from old.enabled or new.epoch is distinct from old.epoch then
   raise exception 'activation requires an explicit state transition' using errcode='55000';
 end if;
 if exists (
   select 1 from (values
       """ + pairs + """
   ) required(rel, name)
   where not exists(select 1 from pg_trigger t where t.tgrelid=required.rel
     and t.tgname::text=required.name and t.tgenabled in ('O','A') and not t.tgisinternal)
 ) then raise exception 'all check-in writer fences must remain enabled' using errcode='55000'; end if;
 if new.enabled and exists(select 1 from public.artists a
   where not exists(select 1 from crm_private.lifecycle_schedule_generation_checkin_v1 g where g.artist_id=a.id))
 then raise exception 'check-in schedule generations not initialized' using errcode='55000'; end if;
 new.epoch:=old.epoch+1;
 return new;
end
$activation$;
revoke all on function crm_private.guard_checkin_browser_activation() from public,anon,authenticated,service_role;
create trigger guard_checkin_browser_activation before insert or update or delete
on crm_private.checkin_browser_activation for each row execute function crm_private.guard_checkin_browser_activation();
"""
    sql += guard
    grants = re.findall(r'^grant execute on function (.+?) to authenticated;',sql,re.M)
    assert grants == ['public.manage_scheduled_checkin_cancellation(uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)'], grants
    assert 'lifecycle_checkin_plugin_' not in sql
    sql = replace_once(sql, f'grant execute on function {grants[0]} to authenticated;', NO_GRANT)
    return HEADER + sql

if __name__ == '__main__':
    print(render(),end='')
