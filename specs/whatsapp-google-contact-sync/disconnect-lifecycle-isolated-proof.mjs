// Supplemental real PostgreSQL proof. No network/host mounts, no live DB.
// Exact canonical binding/connection/metadata functions; minimal synthetic
// schema and stubs for unrelated presentation/audit/reconciliation functions.
// The installed-schema test in CI is separately required for promotion.
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const root=new URL('../../',import.meta.url);
const read=p=>readFileSync(new URL(p,root),'utf8');
function fn(path,name){
  const s=read(path);
  const start=s.indexOf('create or replace function '+name+'(');
  assert.ok(start>=0,name);
  const end=s.indexOf('$$;',s.indexOf('as $$',start));
  assert.ok(end>start,name);
  return s.slice(start,end+3);
}
const prelude=`
create schema crm_private;
create role anon;
create role authenticated;
create role service_role;
create type public.artist_integration_type as enum ('calendar');
create table public.artists(id uuid primary key,slug text not null,is_active boolean not null);
insert into public.artists values ('a1111111-1111-4111-8111-111111111111','vladimir',true),
 ('a2222222-2222-4222-8222-222222222222','kristina',true);
create table public.artist_integrations(
 id uuid primary key default gen_random_uuid(),
 artist_id uuid not null references public.artists(id),integration_type public.artist_integration_type not null,
 provider text not null,integration_key text not null,external_account_label text,
 configuration jsonb not null default '{}',is_enabled boolean not null,updated_at timestamptz not null default now(),
 unique(artist_id,integration_type,integration_key));
create function crm_private.require_active_artist(uuid) returns void language plpgsql as $$
begin if not exists(select 1 from public.artists where id=$1 and is_active) then raise exception 'inactive'; end if; end;$$;
create function crm_private.normalized_calendar_presentation(uuid,jsonb) returns jsonb language sql as $$select coalesce($2,'{}'::jsonb)$$;
create function crm_private.log_artist_activity(uuid,text,text,uuid,uuid,uuid,uuid,uuid,uuid,jsonb) returns void language sql as $$select null::void$$;
create function crm_private.log_activity(text,text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,jsonb) returns void language sql as $$select null::void$$;
create function crm_private.reconcile_google_contact_sync(uuid) returns integer language sql as $$select 0$$;
create function crm_private.reconcile_artist_availability_calendar(uuid) returns integer language sql as $$select 0$$;
`;
const base='supabase/migrations/0006_functions_triggers.sql';
const contacts='supabase/migrations/20260917233100_whatsapp_google_contact_sync.sql';
const registry=read('supabase/migrations/20261212213014_google_contacts_durable_recovery.sql');
const end=registry.indexOf('create table if not exists crm_private.google_contacts_recovery_receipts');
assert.ok(end>0);
const dir='specs/whatsapp-google-contact-sync/';
const test=read(dir+'disconnect-lifecycle-candidate-test.sql').replace(
  '\\ir disconnect-lifecycle-candidate.sql',()=>read(dir+'disconnect-lifecycle-candidate.sql'));
const sql=[prelude,fn(base,'crm_private.jwt_role'),fn(base,'crm_private.is_service_backend'),
 fn(base,'public.set_updated_at'),
 'create trigger artist_integrations_set_updated_at before update on public.artist_integrations for each row execute function public.set_updated_at();',
 fn(contacts,'crm_private.google_contacts_sync_enabled'),fn(contacts,'public.set_google_contacts_sync'),
 fn('supabase/migrations/20260921150000_shared_calendar_destination.sql','public.set_calendar_connection_metadata'),
 registry.slice(0,end)].join('\n');
if(process.argv.includes('--bootstrap-sql')) {
  process.stdout.write(sql);
  process.exit(0);
}
const proofSql=sql+'\n'+test;
const result=spawnSync('docker',['run','--rm','-i','--network','none','--user','postgres','--entrypoint','sh',
 'public.ecr.aws/supabase/postgres:17.6.1.143','-ec',
 'initdb -A trust -D /tmp/contacts-pg >/dev/null; pg_ctl -D /tmp/contacts-pg -o "-k /tmp -c listen_addresses= " -w start >/dev/null; psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 -f -; pg_ctl -D /tmp/contacts-pg -m fast -w stop >/dev/null'],
 {input:proofSql,encoding:'utf8',timeout:90000});
process.stdout.write(result.stdout||'');
process.stderr.write(result.stderr||'');
assert.equal(result.status,0,result.error?.message);
assert.equal((result.stderr.match(/PASS \d+:/g)||[]).length,10);
console.log('10/10 isolated PostgreSQL assertions; not full canonical schema.');
