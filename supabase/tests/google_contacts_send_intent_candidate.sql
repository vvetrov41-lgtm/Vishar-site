-- Candidate only: transactional PostgreSQL test; no production migration.
-- Run in the disposable database only.
begin;
-- #1594 isolated send-intent candidate. Not a deployed migration.
-- An intent survives a Worker crash, expired lease, or lost acknowledgement.
-- Hashes are private pseudonymous data, not anonymized data.
create table crm_private.google_contacts_send_intents (
  artist_id uuid not null,
  phone_hash bytea not null,
  account_hash bytea not null,
  integration_id uuid not null,
  intent_id uuid not null unique default gen_random_uuid(),
  outbox_id uuid not null,
  worker_id text not null,
  binding_updated_at timestamptz not null,
  state text not null default 'reserved' check (state in ('reserved','confirmed')),
  created_at timestamptz not null default clock_timestamp(),
  primary key (artist_id, phone_hash),
  unique (account_hash, phone_hash),
  check (octet_length(phone_hash)=32 and octet_length(account_hash)=32)
);
alter table crm_private.google_contacts_send_intents enable row level security;
revoke all on crm_private.google_contacts_send_intents from public, anon, authenticated, service_role;

-- No credential or route authority comes from the Worker arguments. They are
-- expected values only; compare them with the live leased row and pinned route.
-- Lock order integration -> job -> client, matching recovery's integration/job order.
create or replace function crm_private.google_contacts_intent_context(
  p_outbox_id uuid, p_worker_id text, p_phone text,
  p_account_label text, p_binding_updated_at timestamptz
) returns table(artist_id uuid, integration_id uuid, phone_hash bytea, account_hash bytea)
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_artist uuid;
  v_slug text;
  v_integration public.artist_integrations%rowtype;
  v_job public.integration_outbox%rowtype;
  v_phone text;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts intent is backend-only' using errcode='42501';
  end if;
  if coalesce(p_worker_id,'') !~ '^[a-z][a-z0-9_-]{2,127}$'
    or coalesce(p_phone,'') !~ E'^\\+[1-9][0-9]{7,14}$'
    or nullif(btrim(p_account_label),'') is null
    or p_binding_updated_at is null or not isfinite(p_binding_updated_at) then
    raise exception 'Google Contacts intent proof invalid' using errcode='22023';
  end if;
  select o.artist_id, a.slug into v_artist,v_slug
  from public.integration_outbox o join public.artists a on a.id=o.artist_id
  where o.id=p_outbox_id and o.kind='google_contact_create' and a.is_active;
  if not found then
    raise exception 'Google Contacts intent job invalid' using errcode='55000';
  end if;
  select i.* into v_integration from public.artist_integrations i
  where i.artist_id=v_artist and i.integration_type='calendar'
    and i.provider='google' and i.integration_key='google_calendar_'||v_slug
  for update;
  if not found or v_integration.is_enabled is distinct from true
    or v_integration.updated_at is distinct from p_binding_updated_at
    or lower(btrim(v_integration.external_account_label)) is distinct from lower(btrim(p_account_label))
    or not crm_private.google_contacts_sync_enabled(v_artist) then
    raise exception 'Google Contacts intent binding invalid' using errcode='55000';
  end if;
  select o.* into v_job from public.integration_outbox o
  where o.id=p_outbox_id and o.kind='google_contact_create' and o.artist_id=v_artist for update;
  if not found or v_job.status<>'leased' or v_job.leased_by is distinct from p_worker_id
    or v_job.lease_expires_at is null or v_job.lease_expires_at<=clock_timestamp()
    or v_job.payload->>'client_id' is distinct from v_job.client_id::text
    or v_job.dedupe_key is distinct from ('google_contact_create:'||v_artist::text||':'||v_job.client_id::text)
    or not crm_private.google_contact_client_eligible(v_artist,v_job.client_id) then
    raise exception 'Google Contacts intent lease invalid' using errcode='55000';
  end if;
  select c.phone_normalized into v_phone from public.clients c where c.id=v_job.client_id for share;
  if not found or v_phone is distinct from p_phone then
    raise exception 'Google Contacts intent phone changed' using errcode='55000';
  end if;
  return query select v_artist,v_integration.id,
    sha256(convert_to(v_phone,'UTF8')),
    sha256(convert_to(lower(btrim(v_integration.external_account_label)),'UTF8'));
end;
$$;
revoke all on function crm_private.google_contacts_intent_context(uuid,text,text,text,timestamptz)
 from public,anon,authenticated,service_role;

-- A positive exact-phone observation may confirm an unresolved intent, even
-- after the original lease expires. Absence cannot remove the fence.
-- Reserve returns a new permit ONLY on the inserting transaction. A repeated
-- request, including one whose response was lost, never returns that permit.
create or replace function public.prepare_google_contact_send(
  p_outbox_id uuid,p_worker_id text,p_phone text,p_account_label text,
  p_binding_updated_at timestamptz,p_observed_existing boolean default false
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_ctx record; v_intent uuid; v_existing crm_private.google_contacts_send_intents%rowtype;
begin
  if p_observed_existing is null then
    raise exception 'Google Contacts intent observation invalid' using errcode='22023';
  end if;
  select * into v_ctx from crm_private.google_contacts_intent_context(
    p_outbox_id,p_worker_id,p_phone,p_account_label,p_binding_updated_at);
  insert into crm_private.google_contacts_send_intents
    (artist_id,phone_hash,account_hash,integration_id,outbox_id,worker_id,binding_updated_at,state)
  values (v_ctx.artist_id,v_ctx.phone_hash,v_ctx.account_hash,v_ctx.integration_id,
    p_outbox_id,p_worker_id,p_binding_updated_at,
    case when p_observed_existing then 'confirmed' else 'reserved' end)
  on conflict do nothing returning intent_id into v_intent;
  if v_intent is not null then
    if p_observed_existing then return jsonb_build_object('status','existing'); end if;
    return jsonb_build_object('status','reserved','intent_id',v_intent);
  end if;
  select i.* into v_existing from crm_private.google_contacts_send_intents i
  where i.artist_id=v_ctx.artist_id and i.phone_hash=v_ctx.phone_hash for update;
  if not found or v_existing.account_hash is distinct from v_ctx.account_hash
     or v_existing.integration_id is distinct from v_ctx.integration_id then
    return jsonb_build_object('status','binding_conflict');
  end if;
  if p_observed_existing then
    update crm_private.google_contacts_send_intents set state='confirmed'
    where intent_id=v_existing.intent_id;
    return jsonb_build_object('status','existing');
  end if;
  return jsonb_build_object('status','blocked');
end;
$$;
revoke all on function public.prepare_google_contact_send(uuid,text,text,text,timestamptz,boolean)
 from public,anon,authenticated,service_role;
grant execute on function public.prepare_google_contact_send(uuid,text,text,text,timestamptz,boolean) to service_role;

-- Only the exact original reservation, with live lease and unchanged binding,
-- may be released after a definitive provider rejection. A timeout, ambiguous
-- response, failed acknowledgement or empty search is NEVER such a rejection.
-- The trusted adapter must classify the definitive rejection, not the browser.
create or replace function public.finish_google_contact_send(
  p_outbox_id uuid,p_worker_id text,p_phone text,p_account_label text,
  p_binding_updated_at timestamptz,p_intent_id uuid,p_disposition text
) returns boolean
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_ctx record;
begin
  if p_disposition is null or p_disposition not in ('confirmed','definitive_rejection') then
    raise exception 'Google Contacts intent disposition invalid' using errcode='22023';
  end if;
  select * into v_ctx from crm_private.google_contacts_intent_context(
    p_outbox_id,p_worker_id,p_phone,p_account_label,p_binding_updated_at);
  if p_disposition='confirmed' then
    update crm_private.google_contacts_send_intents i set state='confirmed'
    where i.intent_id=p_intent_id and i.outbox_id=p_outbox_id
      and i.worker_id=p_worker_id and i.artist_id=v_ctx.artist_id
      and i.integration_id=v_ctx.integration_id and i.account_hash=v_ctx.account_hash
      and i.phone_hash=v_ctx.phone_hash and i.binding_updated_at=p_binding_updated_at;
  else
    delete from crm_private.google_contacts_send_intents i
    where i.intent_id=p_intent_id and i.outbox_id=p_outbox_id
      and i.worker_id=p_worker_id and i.artist_id=v_ctx.artist_id
      and i.integration_id=v_ctx.integration_id and i.account_hash=v_ctx.account_hash
      and i.phone_hash=v_ctx.phone_hash and i.binding_updated_at=p_binding_updated_at
      and i.state='reserved';
  end if;
  return found;
end;
$$;
revoke all on function public.finish_google_contact_send(uuid,text,text,text,timestamptz,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function public.finish_google_contact_send(uuid,text,text,text,timestamptz,uuid,text) to service_role;

select plan(16);
select ok(not has_function_privilege('authenticated','public.prepare_google_contact_send(uuid,text,text,text,timestamptz,boolean)','EXECUTE'),'browser cannot reserve');
select ok(not has_function_privilege('service_role','crm_private.google_contacts_intent_context(uuid,text,text,text,timestamptz)','EXECUTE'),'context helper is private');
insert into public.artist_integrations
 (artist_id,integration_type,provider,integration_key,external_account_label,configuration,is_enabled)
values ('a1111111-1111-4111-8111-111111111111','calendar','google','google_calendar_vladimir',
 'contacts-intent@example.test','{"google_contacts_sync":true,"connection_mode":"worker_oauth","oauth_scope":"calendar.events","calendar_id":"primary","artist_slug":"vladimir"}',true)
on conflict (artist_id,integration_type,integration_key) do update
 set external_account_label=excluded.external_account_label,configuration=excluded.configuration,is_enabled=true;
insert into public.clients(id,full_name,phone,workspace_id)
select v.id, 'Synthetic Intent Fixture', '+447700901099', a.workspace_id
from (values ('ca629999-9999-4999-8999-999999999999'::uuid),('ca629998-9999-4999-8999-999999999999'::uuid)) v(id)
cross join public.artists a where a.id='a1111111-1111-4111-8111-111111111111';
insert into public.enquiries(id,client_id,reference_number,idempotency_key,intake_fingerprint,
 client_identifier_conflict,submitted_full_name,submitted_email,submitted_phone,submitted_preferred_contact,
 privacy_notice_version,privacy_acknowledged_at,artist_id)
select v.id,v.client_id,v.ref,v.key::uuid,repeat('c',64),false,'Synthetic Intent Fixture',v.email,
 '+447700901099','WhatsApp','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111'
from (values
 ('e6299999-9999-4999-8999-999999999999'::uuid,'ca629999-9999-4999-8999-999999999999'::uuid,'ENQ-2099-9699','97999999-9999-4999-8999-999999999999','intent-a@example.test'),
 ('e6299998-9999-4999-8999-999999999999'::uuid,'ca629998-9999-4999-8999-999999999999'::uuid,'ENQ-2099-9698','97999998-9999-4999-8999-999999999999','intent-b@example.test')
) v(id,client_id,ref,key,email);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temp table intent_fixture as select o.id,o.client_id,i.updated_at as binding
from public.integration_outbox o join public.artist_integrations i on i.artist_id=o.artist_id
where o.kind='google_contact_create' and i.integration_key='google_calendar_vladimir'
 and o.client_id in ('ca629999-9999-4999-8999-999999999999','ca629998-9999-4999-8999-999999999999');
select is((select count(*)::integer from intent_fixture),2,'two eligible jobs share phone');
-- Deterministically represent two workers with independently leased jobs.
update public.integration_outbox o set status='leased',leased_by='intent-worker-a',leased_at=now(),lease_expires_at=clock_timestamp()+interval '2 minutes'
where o.id=(select id from intent_fixture where client_id='ca629999-9999-4999-8999-999999999999');
update public.integration_outbox o set status='leased',leased_by='intent-worker-b',leased_at=now(),lease_expires_at=clock_timestamp()+interval '2 minutes'
where o.id=(select id from intent_fixture where client_id='ca629998-9999-4999-8999-999999999999');
create temp view intent_a as select * from intent_fixture where client_id='ca629999-9999-4999-8999-999999999999';
create temp view intent_b as select * from intent_fixture where client_id='ca629998-9999-4999-8999-999999999999';
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test',binding,false) from intent_a$q$,
 '55000','Google Contacts intent lease invalid','wrong worker cannot reserve');
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-a','+447700901098','contacts-intent@example.test',binding,false) from intent_a$q$,
 '55000','Google Contacts intent phone changed','stale phone cannot reserve');
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','wrong@example.test',binding,false) from intent_a$q$,
 '55000','Google Contacts intent binding invalid','wrong account cannot reserve');
create temp table permit_a as select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test',binding,false) as receipt from intent_a;
select is((select receipt->>'status' from permit_a),'reserved','first worker obtains one permit');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test',binding,false)->>'status' from intent_a),'blocked','lost reservation response cannot issue permit again');
select is((select public.prepare_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test',binding,false)->>'status' from intent_b),'blocked','second independently leased job cannot issue POST');
select is((select public.finish_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test',binding,(select (receipt->>'intent_id')::uuid from permit_a),'definitive_rejection') from intent_a),true,'explicit rejection releases exact live reservation');
create temp table permit_b as select public.prepare_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test',binding,false) as receipt from intent_b;
select is((select receipt->>'status' from permit_b),'reserved','second worker may reserve after definitive rejection');
update public.integration_outbox set lease_expires_at=clock_timestamp()-interval '1 second' where id=(select id from intent_b);
select throws_ok($q$select public.finish_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test',binding,(select (receipt->>'intent_id')::uuid from permit_b),'definitive_rejection') from intent_b$q$,
 '55000','Google Contacts intent lease invalid','expired worker cannot release reservation');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test',binding,false)->>'status' from intent_a),'blocked','intent survives expiration and negative search');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test',binding,true)->>'status' from intent_a),'existing','positive search can settle ambiguous intent');
select is((select state from crm_private.google_contacts_send_intents),'confirmed','positive observation recorded durably');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test',binding,false)->>'status' from intent_a),'blocked','confirmed contact cannot be created again');
select * from finish();
rollback;
