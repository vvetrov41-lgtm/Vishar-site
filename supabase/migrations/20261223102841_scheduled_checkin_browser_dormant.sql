-- #1590 browser-only dormant migration. No plugin or reply-aware activation.
-- Release is prohibited until the "do not apply" marker below is resolved by a
-- reviewed decision. This header does not lift it.
-- DDL takes writer-blocking locks on automation_jobs, automation_rules, sessions
-- and artists: fail fast. supabase db push already runs this file and its history
-- row in one transaction, so no BEGIN/COMMIT here; apply it no other way.
set local lock_timeout = '2s';
set local statement_timeout = '15s';
create table crm_private.checkin_browser_activation (
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false,
 epoch bigint not null default 0 check(epoch>=0 and (not enabled or epoch>0))
);
alter table crm_private.checkin_browser_activation enable row level security;
revoke all on crm_private.checkin_browser_activation from public,anon,authenticated,service_role;
insert into crm_private.checkin_browser_activation(singleton) values(true);

-- A session/purpose decision is independent of rule UUID and revision.
-- Intentionally transaction-local DDL: do not apply this to production.
create table crm_private.lifecycle_manual_cancel_checkin_v1 (
  artist_id uuid not null,
  session_id uuid not null,
  purpose text not null check (purpose='post_session_checkin'),
  job_id uuid not null,
  actor_id uuid not null,
  reason text not null check (reason in ('operator_requested','client_already_updated')),
  cancelled_at timestamptz not null default now(),
  primary key (artist_id,session_id,purpose)
);
alter table crm_private.lifecycle_manual_cancel_checkin_v1 enable row level security;
revoke all on crm_private.lifecycle_manual_cancel_checkin_v1 from public,anon,authenticated,service_role;

-- Shared, namespaced transaction lock for the exact logical occurrence.
create function crm_private.lifecycle_cancel_checkin_v1_lock(p_artist uuid,p_session uuid,p_purpose text)
returns bigint language sql immutable
set search_path=pg_catalog as $lock$
 select hashtextextended('lifecycle-cancel-candidate:' || p_artist::text || ':' || p_session::text || ':' || p_purpose,0)
$lock$;
revoke all on function crm_private.lifecycle_cancel_checkin_v1_lock(uuid,uuid,text)
 from public,anon,authenticated,service_role;

create function crm_private.fence_lifecycle_cancel_checkin_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,crm_private as $fence$
declare v_cancelled_at timestamptz;
begin
  if new.status<>'pending' or new.action_type<>'send_client_message'
    or new.message_purpose is distinct from 'post_session_checkin' or new.session_id is null
  then return new; end if;
  -- A contending writer must retry rather than wait while holding unrelated
  -- locks or create a pending row behind a cancellation. Whether the actual
  -- scheduler can safely retry this conflict is a release-blocking test.
  if not pg_try_advisory_xact_lock(crm_private.lifecycle_cancel_checkin_v1_lock(new.artist_id,new.session_id,new.message_purpose)) then
    raise exception 'lifecycle occurrence decision busy' using errcode='40001';
  end if;
  select d.cancelled_at into v_cancelled_at
  from crm_private.lifecycle_manual_cancel_checkin_v1 d
  where d.artist_id=new.artist_id and d.session_id=new.session_id and d.purpose=new.message_purpose;
  if found then
    new.status:='cancelled';
    new.cancelled_at:=v_cancelled_at;
    new.last_error_category:=null;
  end if;
  return new;
end;
$fence$;
revoke all on function crm_private.fence_lifecycle_cancel_checkin_v1()
 from public,anon,authenticated,service_role;
create trigger lifecycle_cancel_checkin_v1_fence
before insert or update of status,artist_id,session_id,message_purpose
on public.automation_jobs for each row execute function crm_private.fence_lifecycle_cancel_checkin_v1();

-- Rollback-only schedule generation. Unlike a block snapshot, this
-- advances even if a later edit restores exactly the previous dates.
-- Coarse artist scope deliberately invalidates unrelated confirmations.
-- Existing schedule writers are affected ONLY in this disposable test.
create table crm_private.lifecycle_schedule_generation_checkin_v1 (
 artist_id uuid primary key,
 generation bigint not null check (generation>0)
);
alter table crm_private.lifecycle_schedule_generation_checkin_v1 enable row level security;
revoke all on crm_private.lifecycle_schedule_generation_checkin_v1 from public,anon,authenticated,service_role;

create function crm_private.bump_lifecycle_schedule_generation_checkin_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $epoch$
declare
 affected uuid[];
 a uuid;
begin
 if tg_table_name='artists' then
   if old.timezone is not distinct from new.timezone then return null; end if;
   affected:=array[new.id];
 elsif tg_op='INSERT' then affected:=array[new.artist_id];
 elsif tg_op='DELETE' then affected:=array[old.artist_id];
 else
   if row(old.id,old.artist_id,old.client_id,old.project_id,old.appointment_type,
          old.status,old.start_at,old.end_at,old.actual_end_at)
      is not distinct from
      row(new.id,new.artist_id,new.client_id,new.project_id,new.appointment_type,
          new.status,new.start_at,new.end_at,new.actual_end_at) then
     return null;
   end if;
   affected:=array[old.artist_id,new.artist_id];
 end if;
 -- A writer commits its generation and changed session together. Never
 -- wait for the generation while holding a session/artist row lock. The
 -- private try-lock also serializes first inserts for an absent counter.
 -- 40001 aborts the caller transaction; production retry compatibility
 -- must be proved before these rollback-only triggers can be promoted.
 for a in select distinct x from unnest(affected) as ids(x) where x is not null order by x
 loop
   if not pg_try_advisory_xact_lock(hashtextextended('lifecycle-schedule-generation-candidate:'||a::text,0)) then
     raise exception 'lifecycle schedule generation busy' using errcode='40001';
   end if;
   begin
     perform 1 from crm_private.lifecycle_schedule_generation_checkin_v1 g
     where g.artist_id=a for update nowait;
   exception when lock_not_available then
     raise exception 'lifecycle schedule generation busy' using errcode='40001';
   end;
   insert into crm_private.lifecycle_schedule_generation_checkin_v1 as g(artist_id,generation)
   values(a,1) on conflict(artist_id) do update set generation=g.generation+1;
 end loop;
 return null;
end;
$epoch$;
revoke all on function crm_private.bump_lifecycle_schedule_generation_checkin_v1()
 from public,anon,authenticated,service_role;
create trigger lifecycle_schedule_generation_checkin_v1
after insert or delete or update
on public.sessions for each row execute function crm_private.bump_lifecycle_schedule_generation_checkin_v1();
create trigger lifecycle_timezone_generation_checkin_v1
after update of timezone on public.artists
for each row execute function crm_private.bump_lifecycle_schedule_generation_checkin_v1();

-- Install writer triggers before the backfill; CREATE TRIGGER takes
-- table locks retained to commit. Never overwrite a generation.
insert into crm_private.lifecycle_schedule_generation_checkin_v1(artist_id,generation)
select id,1 from public.artists on conflict(artist_id) do nothing;

-- Rollback-only row-local revision witness for job/rule ABA. Existing
-- updated_at uses transaction time and rule version excludes is_enabled.
-- A private noncycling sequence avoids a second row lock and does not
-- recycle a witness on reinsert of a row with the same UUID. Gaps are OK.
-- The witness is included in the existing locked full-row revision hash.
-- No installed table shape, sequence privilege or trigger is changed.
create sequence crm_private.lifecycle_job_rule_witness_checkin_v1 as bigint no cycle;
revoke all on sequence crm_private.lifecycle_job_rule_witness_checkin_v1
 from public,anon,authenticated,service_role;
alter table public.automation_jobs add column lifecycle_witness_checkin_v1 bigint not null default 0;
alter table public.automation_rules add column lifecycle_witness_checkin_v1 bigint not null default 0;
create function crm_private.bump_lifecycle_job_rule_witness_checkin_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,crm_private as $witness$
begin
 if new.message_purpose='post_session_checkin' then
   new.lifecycle_witness_checkin_v1:=nextval('crm_private.lifecycle_job_rule_witness_checkin_v1'::regclass);
 elsif tg_op='UPDATE' then
   if old.message_purpose='post_session_checkin' then
     new.lifecycle_witness_checkin_v1:=nextval('crm_private.lifecycle_job_rule_witness_checkin_v1'::regclass);
   else
     new.lifecycle_witness_checkin_v1:=old.lifecycle_witness_checkin_v1;
   end if;
 else
   new.lifecycle_witness_checkin_v1:=0;
 end if;
 return new;
end;
$witness$;
revoke all on function crm_private.bump_lifecycle_job_rule_witness_checkin_v1()
 from public,anon,authenticated,service_role;
create trigger zz_lifecycle_job_witness_checkin_v1
before insert or update on public.automation_jobs
for each row execute function crm_private.bump_lifecycle_job_rule_witness_checkin_v1();
create trigger zz_lifecycle_rule_witness_checkin_v1
before insert or update on public.automation_rules
for each row execute function crm_private.bump_lifecycle_job_rule_witness_checkin_v1();

-- Test-only block-aware preflight. Same artist schedule lock as the
-- executor; never wait behind a different member's schedule/status edit.
-- A future confirmed final day may be explicitly cancelled in advance.
-- A completed block must satisfy the canonical dispatch disposition.
create function crm_private.lifecycle_cancel_block_checkin_v1(p_artist uuid,p_session uuid,p_job uuid)
returns jsonb language plpgsql
set search_path=pg_catalog,public,crm_private
set timezone='UTC'
as $block$
declare
 expected integer;
 locked_count integer;
 anchor uuid;
 disposition text;
 target_status text;
 members jsonb;
 schedule_generation bigint;
begin
 if not pg_try_advisory_xact_lock(hashtextextended('crm:artist-schedule:'||p_artist::text,0)) then
   return null;
 end if;
 -- Prevent any committed membership change while observing the block.
 -- Missing generation is an invalid observation, never initialize on read.
 begin
   select g.generation into schedule_generation
   from crm_private.lifecycle_schedule_generation_checkin_v1 g
   where g.artist_id=p_artist for share nowait;
   if not found then return null; end if;
 exception when lock_not_available then return null;
 end;
 select count(*) into expected from crm_private.session_lifecycle_block(p_session);
 begin
   with locked as materialized (
     select s.id from public.sessions s
     join crm_private.session_lifecycle_block(p_session) b on b.session_id=s.id
     where s.artist_id=p_artist
     order by s.id for share of s nowait
   ) select count(*) into locked_count from locked;
 exception when lock_not_available then return null;
 end;
 if expected<>locked_count then return null; end if;
 select b.session_id into anchor from crm_private.session_lifecycle_block(p_session) b
 order by b.end_at desc,b.session_id desc limit 1;
 select s.status::text into target_status from public.sessions s
 where s.id=p_session and s.artist_id=p_artist;
 disposition:=crm_private.lifecycle_block_disposition(p_job);
 members:=crm_private.lifecycle_email_members(p_session,'post_session_checkin');
 return jsonb_build_object('anchor',anchor,'members',members,'disposition',disposition,
   'schedule_generation',schedule_generation,
   'activation_epoch',(select epoch from crm_private.checkin_browser_activation where singleton),
   'eligible',coalesce(anchor=p_session and expected>0 and (
     (target_status='completed' and disposition='eligible')
     or (target_status='confirmed' and disposition='defer')),false));
end;
$block$;
revoke all on function crm_private.lifecycle_cancel_block_checkin_v1(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;

create function crm_private.cancel_pending_lifecycle_job_checkin_v1(
  p_artist_id uuid, p_job_id uuid, p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  j public.automation_jobs%rowtype;
  v_reason text := coalesce(p_reason,'operator_requested');
  v_block jsonb;
begin
  if auth.uid() is null then
    raise exception 'operator sign-in required' using errcode='42501';
  end if;
  perform crm_private.require_artist_access(p_artist_id,'manage_automations');
  perform crm_private.require_active_artist(p_artist_id);
  if v_reason not in ('operator_requested','client_already_updated') then
    raise exception 'unsupported cancellation reason' using errcode='22023';
  end if;
  -- Same lock as the lifecycle executor. Authorization precedes the lookup.
  select a.* into j from public.automation_jobs a
  join public.sessions s on s.id=a.session_id and s.artist_id=a.artist_id
  where a.id=p_job_id and a.artist_id=p_artist_id
    and a.action_type='send_client_message'
    and a.message_purpose='post_session_checkin'
  for update of a;
  if not found then
    return jsonb_build_object('outcome','not_available');
  end if;
  -- The same occurrence lock also fences new pending rows for this logical
  -- occurrence. Try, do not wait while holding a job lock.
  if not pg_try_advisory_xact_lock(crm_private.lifecycle_cancel_checkin_v1_lock(j.artist_id,j.session_id,j.message_purpose)) then
    return jsonb_build_object('outcome','too_late_or_uncertain');
  end if;
  -- A recorded decision makes replay stable even after new terminal revisions.
  if exists(select 1 from crm_private.lifecycle_manual_cancel_checkin_v1 d
    where d.artist_id=j.artist_id and d.session_id=j.session_id and d.purpose=j.message_purpose
      and d.job_id=j.id and j.status='cancelled') then
    return jsonb_build_object('outcome','already_cancelled','job_id',j.id,'cancelled_at',j.cancelled_at);
  end if;
  -- Never infer that a downstream artifact has not reached its provider.
  if exists(select 1 from public.email_messages m where m.automation_job_id=j.id)
    or exists(select 1 from crm_private.lifecycle_whatsapp_payloads m where m.automation_job_id=j.id)
    or exists(select 1 from crm_private.lifecycle_instagram_payloads m where m.automation_job_id=j.id)
    or exists(select 1 from public.automation_jobs sibling where sibling.artist_id=j.artist_id
      and sibling.session_id=j.session_id and sibling.message_purpose=j.message_purpose and sibling.id<>j.id)
  then return jsonb_build_object('outcome','too_late_or_uncertain'); end if;
  if j.status='cancelled' and j.attempt_count=0 then
    return jsonb_build_object('outcome','already_cancelled','job_id',j.id,'cancelled_at',j.cancelled_at);
  end if;
  if j.status<>'pending' or j.attempt_count<>0 or j.lifecycle_revision<>1 then
    return jsonb_build_object('outcome','too_late_or_uncertain');
  end if;
  v_block:=crm_private.lifecycle_cancel_block_checkin_v1(j.artist_id,j.session_id,j.id);
  if v_block is null or (v_block->>'eligible') is distinct from 'true' then
    return jsonb_build_object('outcome','too_late_or_uncertain');
  end if;
  insert into crm_private.lifecycle_manual_cancel_checkin_v1(artist_id,session_id,purpose,job_id,actor_id,reason)
  values (j.artist_id,j.session_id,j.message_purpose,j.id,auth.uid(),v_reason);
  update public.automation_jobs a set status='cancelled', cancelled_at=now(),last_error_category=null
  where a.id=j.id returning a.* into j;
  perform crm_private.log_artist_activity(j.artist_id,'automation.job_cancelled',
    case when public.is_owner() then 'owner' else 'staff' end,auth.uid(),
    null,null,null,null,null,
    jsonb_build_object('job_id',j.id,'session_id',j.session_id,'reason',v_reason,'attempt_count',j.attempt_count));
  return jsonb_build_object('outcome','cancelled','job_id',j.id,'cancelled_at',j.cancelled_at);
end;
$function$;
revoke all on function crm_private.cancel_pending_lifecycle_job_checkin_v1(uuid,uuid,text)
 from public,anon,authenticated,service_role;


-- Receipt protocol candidate: reserve before submitting the cancellation.
-- This is rollback-only, not an exposed production API. The original
-- primitive is retained for the earlier concurrency tests only.
create table crm_private.lifecycle_cancel_operation_checkin_v1 (
  operation_id uuid primary key default gen_random_uuid(),
  artist_id uuid not null,
  session_id uuid not null,
  job_id uuid not null,
  actor_id uuid not null,
  revision text not null,
  reason text not null check (reason in ('operator_requested','client_already_updated')),
  outcome text check (outcome in ('cancelled','already_cancelled','too_late_or_uncertain','stale_revision','abandoned')),
  created_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz,
  check ((outcome is null) = (settled_at is null))
);
create unique index lifecycle_cancel_one_unsettled_checkin_v1
on crm_private.lifecycle_cancel_operation_checkin_v1(artist_id,session_id,job_id)
where outcome is null;
alter table crm_private.lifecycle_cancel_operation_checkin_v1 enable row level security;
revoke all on crm_private.lifecycle_cancel_operation_checkin_v1 from public,anon,authenticated,service_role;

create function crm_private.lifecycle_cancel_operation_checkin_v1(
  p_artist uuid,p_session uuid,p_job uuid,p_action text,
  p_revision text default null,p_operation uuid default null,p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
set timezone='UTC'
as $receipt$
declare
 j public.automation_jobs%rowtype;
 s public.sessions%rowtype;
 r public.automation_rules%rowtype;
 o crm_private.lifecycle_cancel_operation_checkin_v1%rowtype;
 actor uuid:=auth.uid();
 revision text;
 block_context jsonb;
 eligible boolean;
 result text;
 reason_code text:=coalesce(p_reason,'operator_requested');
 now_locked timestamptz;
 lease_length constant interval := interval '15 minutes';
begin
 if actor is null then raise exception 'operator sign-in required' using errcode='42501'; end if;
 perform crm_private.require_artist_access(p_artist,'manage_automations');
 perform crm_private.require_active_artist(p_artist);
 if p_action is null or p_action not in ('observe','prepare','cancel','reconcile')
    or reason_code not in ('operator_requested','client_already_updated') then
   raise exception 'unsupported operation' using errcode='22023';
 end if;
 -- Lock in the same direction as the tested job executor; never wait
 -- behind a competing scheduler/session edit while retaining these locks.
 begin
   select * into j from public.automation_jobs a
   where a.id=p_job and a.artist_id=p_artist and a.session_id=p_session
   and a.action_type='send_client_message' and a.message_purpose='post_session_checkin'
   for update nowait;
   if not found then return jsonb_build_object('outcome','not_available'); end if;
   if not pg_try_advisory_xact_lock(crm_private.lifecycle_cancel_checkin_v1_lock(p_artist,p_session,j.message_purpose)) then
     return jsonb_build_object('outcome','too_late_or_uncertain');
   end if;
   select * into s from public.sessions a where a.id=p_session and a.artist_id=p_artist for share nowait;
   if not found then return jsonb_build_object('outcome','not_available'); end if;
   select * into r from public.automation_rules a where a.id=j.rule_id and a.artist_id=p_artist for share nowait;
   if not found then return jsonb_build_object('outcome','not_available'); end if;
 exception when lock_not_available then return jsonb_build_object('outcome','too_late_or_uncertain');
 end;
 block_context:=crm_private.lifecycle_cancel_block_checkin_v1(p_artist,p_session,p_job);
 if block_context is null then
   return jsonb_build_object('outcome','too_late_or_uncertain');
 end if;
 now_locked:=clock_timestamp();
 -- Opaque snapshot includes the canonical block members and final anchor.
 -- The locked monotonic schedule generation fences unseen block ABA.
 -- Job/rule version provenance and installed trigger compatibility remain open.
 revision:=encode(sha256(convert_to(jsonb_build_array(to_jsonb(j),to_jsonb(s),to_jsonb(r),block_context)::text,'UTF8')),'hex');
 eligible:=j.status='pending' and j.attempt_count=0 and j.lifecycle_revision=1
   and r.is_enabled and r.version=j.rule_version
   and s.status in ('confirmed','completed')
   and s.appointment_type=j.condition_appointment_type
   and block_context->>'eligible'='true'
   and not exists(select 1 from crm_private.lifecycle_manual_cancel_checkin_v1 d where d.artist_id=p_artist and d.session_id=p_session and d.purpose=j.message_purpose)
   and not exists(select 1 from public.automation_jobs a where a.artist_id=p_artist and a.session_id=p_session and a.message_purpose=j.message_purpose and a.id<>p_job)
   and not exists(select 1 from public.email_messages m where m.automation_job_id=p_job)
   and not exists(select 1 from crm_private.lifecycle_whatsapp_payloads m where m.automation_job_id=p_job)
   and not exists(select 1 from crm_private.lifecycle_instagram_payloads m where m.automation_job_id=p_job);
 if p_action in ('observe','prepare') then
   select * into o from crm_private.lifecycle_cancel_operation_checkin_v1 a
   where a.artist_id=p_artist and a.session_id=p_session and a.job_id=p_job and a.outcome is null;
   if found and o.created_at > now_locked-lease_length then
     return jsonb_build_object('outcome','unsettled','revision',revision,'can_cancel',false,
       'operation_id',case when o.actor_id=actor then o.operation_id end,
       'operation_revision',case when o.actor_id=actor then o.revision end);
   end if;
   if p_action='observe' then
     return jsonb_build_object('outcome','observed','revision',revision,'can_cancel',eligible,'status',j.status);
   end if;
   if not eligible or p_revision is distinct from revision then
     return jsonb_build_object('outcome','stale_or_unavailable','can_cancel',false);
   end if;
   -- Fence an expired reservation under the same occurrence lock. An
   -- observation alone never settles it or reveals the earlier actor's ID.
   if o.operation_id is not null then
     update crm_private.lifecycle_cancel_operation_checkin_v1 a set outcome='abandoned',settled_at=now_locked
     where a.operation_id=o.operation_id and a.outcome is null;
   end if;
   insert into crm_private.lifecycle_cancel_operation_checkin_v1(artist_id,session_id,job_id,actor_id,revision,reason)
   values(p_artist,p_session,p_job,actor,revision,reason_code) returning * into o;
   return jsonb_build_object('outcome','prepared','operation_id',o.operation_id,'revision',revision);
 end if;
 select * into o from crm_private.lifecycle_cancel_operation_checkin_v1 a
 where a.operation_id=p_operation and a.artist_id=p_artist and a.session_id=p_session and a.job_id=p_job and a.actor_id=actor;
 if not found then return jsonb_build_object('outcome','not_available'); end if;
 if p_action='cancel' then
   if p_revision is distinct from o.revision then return jsonb_build_object('outcome','not_available'); end if;
   if o.outcome is not null then
     return jsonb_build_object('outcome',o.outcome,'operation_id',o.operation_id,'revision',o.revision);
   end if;
   -- The original actor cannot execute after expiry, even without a replacement.
   if o.created_at <= now_locked-lease_length then result:='abandoned';
   elsif o.revision is distinct from revision then result:='stale_revision';
   elsif not eligible then result:='too_late_or_uncertain';
   else
     result:=crm_private.cancel_pending_lifecycle_job_checkin_v1(p_artist,p_job,o.reason)->>'outcome';
     if result not in ('cancelled','already_cancelled','too_late_or_uncertain') then result:='too_late_or_uncertain'; end if;
   end if;
   update crm_private.lifecycle_cancel_operation_checkin_v1 a set outcome=result,settled_at=greatest(a.created_at,clock_timestamp())
   where a.operation_id=o.operation_id;
   return jsonb_build_object('outcome',result,'operation_id',o.operation_id,'revision',o.revision);
 end if;
 -- Reconcile a known reservation, never infer "not committed" from absence.
 -- Settling it under the job lock fences any delayed first cancellation.
 if p_revision is distinct from revision then
   return jsonb_build_object('outcome','still_uncertain','can_cancel',false);
 end if;
 if o.outcome in ('cancelled','already_cancelled') then
   return jsonb_build_object('outcome','cancelled','operation_id',o.operation_id,'revision',o.revision,'current_revision',revision);
 end if;
 if o.outcome is null then
   update crm_private.lifecycle_cancel_operation_checkin_v1 a set outcome='abandoned',settled_at=greatest(a.created_at,clock_timestamp())
   where a.operation_id=o.operation_id;
 end if;
 return jsonb_build_object('outcome',case when eligible then 'safe_to_confirm_again' else 'still_uncertain' end,
    'operation_id',o.operation_id,'revision',o.revision,'current_revision',revision);
end;
$receipt$;
revoke all on function crm_private.lifecycle_cancel_operation_checkin_v1(uuid,uuid,uuid,text,text,uuid,text)
 from public,anon,authenticated,service_role;


-- Test-only public-facing adapter contract. The client generates one attempt
-- before prepare. A committed prepare and its mapping are inseparable.
-- Legacy primitive above remains a rollback-only test seam, not an API to mount.
create table crm_private.lifecycle_cancel_attempt_binding_checkin_v1 (
 actor_id uuid not null,
 client_attempt_id uuid not null,
 artist_id uuid not null,
 session_id uuid not null,
 job_id uuid not null,
 original_revision text not null,
 operation_id uuid not null unique references crm_private.lifecycle_cancel_operation_checkin_v1(operation_id),
 reason text not null check (reason in ('operator_requested','client_already_updated')),
 primary key (actor_id,client_attempt_id)
);
alter table crm_private.lifecycle_cancel_attempt_binding_checkin_v1 enable row level security;
revoke all on crm_private.lifecycle_cancel_attempt_binding_checkin_v1 from public,anon,authenticated,service_role;

create function crm_private.lifecycle_cancel_bound_attempt_checkin_v1(
 p_artist uuid,p_session uuid,p_job uuid,p_action text,p_client_attempt uuid,
 p_original_revision text,p_current_revision text default null,p_refresh uuid default null,p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $binding$
declare
 b crm_private.lifecycle_cancel_attempt_binding_checkin_v1%rowtype;
 actor uuid:=auth.uid();
 receipt jsonb;
 operation uuid;
 reason_code text:=coalesce(p_reason,'operator_requested');
begin
 if actor is null then raise exception 'operator sign-in required' using errcode='42501'; end if;
 perform crm_private.require_artist_access(p_artist,'manage_automations');
 perform crm_private.require_active_artist(p_artist);
 if p_action not in ('prepare','cancel','reconcile') or p_action is null
    or p_client_attempt is null or nullif(p_original_revision,'') is null
    or reason_code not in ('operator_requested','client_already_updated') then
   return jsonb_build_object('outcome','still_uncertain');
 end if;
 select * into b from crm_private.lifecycle_cancel_attempt_binding_checkin_v1 a
 where a.actor_id=actor and a.client_attempt_id=p_client_attempt;
 if found then
   if b.artist_id is distinct from p_artist or b.session_id is distinct from p_session
      or b.job_id is distinct from p_job or b.original_revision is distinct from p_original_revision then
     return jsonb_build_object('outcome','still_uncertain');
   end if;
   -- A prepare replay is never a new authorization. Recover using reconcile.
   if p_action='prepare' then
     return jsonb_build_object('outcome','still_uncertain');
   end if;
 elsif p_action='prepare' then
   -- The savepoint makes a competing binding insert roll back its entire
   -- prepare, including any expired-reservation settlement.
   begin
     receipt:=crm_private.lifecycle_cancel_operation_checkin_v1(p_artist,p_session,p_job,'prepare',p_original_revision,null,reason_code);
     if receipt->>'outcome' is distinct from 'prepared'
        or receipt->>'revision' is distinct from p_original_revision then
       return jsonb_build_object('outcome','still_uncertain');
     end if;
     operation:=(receipt->>'operation_id')::uuid;
     if operation is null then raise exception 'missing operation in prepared receipt'; end if;
     insert into crm_private.lifecycle_cancel_attempt_binding_checkin_v1
       (actor_id,client_attempt_id,artist_id,session_id,job_id,original_revision,operation_id,reason)
     values(actor,p_client_attempt,p_artist,p_session,p_job,p_original_revision,operation,reason_code);
     return jsonb_build_object('outcome','prepared','client_attempt_id',p_client_attempt,'revision',p_original_revision);
   exception when unique_violation then
     return jsonb_build_object('outcome','still_uncertain');
   end;
 else
   -- Missing mapping is not proof that a delayed prepare cannot commit.
   return jsonb_build_object('outcome','still_uncertain');
 end if;
 if p_action='cancel' then
   receipt:=crm_private.lifecycle_cancel_operation_checkin_v1(p_artist,p_session,p_job,'cancel',b.original_revision,b.operation_id,b.reason);
   if receipt->>'operation_id' is distinct from b.operation_id::text
      or receipt->>'revision' is distinct from b.original_revision then
     return jsonb_build_object('outcome','still_uncertain');
   end if;
   return jsonb_build_object('outcome',receipt->>'outcome','client_attempt_id',p_client_attempt,'revision',b.original_revision);
 end if;
 if p_refresh is null or nullif(p_current_revision,'') is null then
   return jsonb_build_object('outcome','still_uncertain');
 end if;
 receipt:=crm_private.lifecycle_cancel_operation_checkin_v1(p_artist,p_session,p_job,'reconcile',p_current_revision,b.operation_id,b.reason);
 if receipt->>'operation_id' is distinct from b.operation_id::text
    or receipt->>'revision' is distinct from b.original_revision
    or receipt->>'current_revision' is distinct from p_current_revision
    or receipt->>'outcome' not in ('safe_to_confirm_again','cancelled','still_uncertain') then
   return jsonb_build_object('outcome','still_uncertain');
 end if;
 -- The bound operation was validated under the occurrence lock. An old
 -- settled operation cannot re-arm an occurrence reserved by someone else.
 if receipt->>'outcome'='safe_to_confirm_again' and exists (
   select 1 from crm_private.lifecycle_cancel_operation_checkin_v1 a
   where a.artist_id=p_artist and a.session_id=p_session and a.job_id=p_job
     and a.operation_id<>b.operation_id and a.outcome is null
 ) then return jsonb_build_object('outcome','still_uncertain'); end if;
 return jsonb_build_object('outcome',receipt->>'outcome','artist_id',p_artist,'session_id',p_session,'job_id',p_job,
   'client_attempt_id',p_client_attempt,'revision',b.original_revision,'current_revision',p_current_revision,'refresh_id',p_refresh);
end;
$binding$;
revoke all on function crm_private.lifecycle_cancel_bound_attempt_checkin_v1(uuid,uuid,uuid,text,uuid,text,text,uuid,text)
 from public,anon,authenticated,service_role;


-- Read-only remount contract. No server reservation ID leaves this boundary.
-- "clear" means no blocking committed reservation was observed under lock;
-- it is NOT evidence that a previously transmitted request cannot arrive.
-- The future caller must also restore any durable local in-flight attempt
-- journal written before transmission; absent/unknown journal fails closed.
create function crm_private.lifecycle_cancel_bound_observation_checkin_v1(
 p_artist uuid,p_session uuid,p_job uuid
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $observation$
declare
 observed jsonb;
 actor uuid:=auth.uid();
 b crm_private.lifecycle_cancel_attempt_binding_checkin_v1%rowtype;
begin
 if actor is null then raise exception 'operator sign-in required' using errcode='42501'; end if;
 perform crm_private.require_artist_access(p_artist,'manage_automations');
 perform crm_private.require_active_artist(p_artist);
 -- This acquires and retains the occurrence lock until transaction end.
 -- Never make an independent unlocked lookup before this read.
 observed:=crm_private.lifecycle_cancel_operation_checkin_v1(p_artist,p_session,p_job,'observe');
 if observed->>'outcome' not in ('observed','unsettled')
    or nullif(observed->>'revision','') is null then
   return jsonb_build_object('recovery','unavailable','can_cancel',false);
 end if;
 select a.* into b from crm_private.lifecycle_cancel_attempt_binding_checkin_v1 a
 join crm_private.lifecycle_cancel_operation_checkin_v1 o on o.operation_id=a.operation_id
 where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session and a.job_id=p_job
   and o.actor_id=actor and o.artist_id=p_artist and o.session_id=p_session and o.job_id=p_job
   and o.revision=a.original_revision and o.outcome is null;
 if found then
   -- Restore the caller's own client attempt, even if its lease expired.
   return jsonb_build_object('recovery','pending','can_cancel',false,'revision',observed->>'revision',
     'client_attempt_id',b.client_attempt_id,'original_revision',b.original_revision,
     'artist_id',p_artist,'session_id',p_session,'job_id',p_job);
 end if;
 if observed->>'outcome'='unsettled' then
   -- Other actor or legacy unbound test reservation: no identity disclosure.
   return jsonb_build_object('recovery','unavailable','can_cancel',false,'revision',observed->>'revision');
 end if;
 return jsonb_build_object('recovery','clear','can_cancel',coalesce((observed->>'can_cancel')::boolean,false),
   'revision',observed->>'revision','status',observed->>'status',
   'artist_id',p_artist,'session_id',p_session,'job_id',p_job);
end;
$observation$;
revoke all on function crm_private.lifecycle_cancel_bound_observation_checkin_v1(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;


-- Rollback-only admission gate. The existing public candidate primitives
-- remain accessible solely for earlier test scenarios. This is NOT a migration.
-- Any installed version must expose only the fenced contract; old unfenced
-- prepare/cancel functions must remain private implementation details.
create table crm_private.lifecycle_cancel_admission_checkin_v1 (
 actor_id uuid not null,
 artist_id uuid not null,
 session_id uuid not null,
 generation bigint not null check (generation between 1 and 256),
 job_id uuid not null,
 revision text not null,
 challenge uuid not null,
 valid_until bigint not null,
 client_attempt_id uuid,
 -- Browser and separately approved plugin principals share the monotonic
 -- generation but cannot read or consume each other's receipts.
 principal_id uuid not null default '00000000-0000-0000-0000-000000000000',
 primary key(actor_id,artist_id,session_id,generation),
 unique(actor_id,artist_id,session_id,challenge),
 unique(actor_id,client_attempt_id),
 foreign key(actor_id,client_attempt_id) references crm_private.lifecycle_cancel_attempt_binding_checkin_v1(actor_id,client_attempt_id)
);
alter table crm_private.lifecycle_cancel_admission_checkin_v1 enable row level security;
revoke all on crm_private.lifecycle_cancel_admission_checkin_v1 from public,anon,authenticated,service_role;

create function crm_private.lifecycle_admission_receipt_checkin_v1(a crm_private.lifecycle_cancel_admission_checkin_v1)
returns jsonb language sql stable
set search_path=pg_catalog,crm_private
as $admission_receipt$
 select jsonb_build_object('actorId',a.actor_id,'artistId',a.artist_id,'sessionId',a.session_id,
 'jobId',a.job_id,'generation',a.generation,'revision',a.revision,'admissionChallenge',a.challenge,'validUntil',a.valid_until)
$admission_receipt$;
revoke all on function crm_private.lifecycle_admission_receipt_checkin_v1(crm_private.lifecycle_cancel_admission_checkin_v1)
 from public,anon,authenticated,service_role;

create function crm_private.lifecycle_cancel_admitted_core_checkin_v1(
 p_principal uuid,p_artist uuid,p_session uuid,p_job uuid,p_action text,
 p_generation bigint default null,p_challenge uuid default null,p_revision text default null,
 p_attempt uuid default null,p_current_generation bigint default null,p_current_challenge uuid default null,
 p_current_revision text default null,p_refresh uuid default null
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $admitted$
declare
 actor uuid:=auth.uid();
 observed jsonb;
 result jsonb;
 current_a crm_private.lifecycle_cancel_admission_checkin_v1%rowtype;
 original_a crm_private.lifecycle_cancel_admission_checkin_v1%rowtype;
 pending_a crm_private.lifecycle_cancel_admission_checkin_v1%rowtype;
 discovery jsonb;
 settled_a crm_private.lifecycle_cancel_admission_checkin_v1%rowtype;
 settled_outcome text;
 readback jsonb;
 active_operation boolean;
 current_rev text;
 now_ms bigint;
 can_prepare boolean;
 unavailable constant jsonb:=jsonb_build_object('outcome','unavailable');
begin
 if actor is null then raise exception 'operator sign-in required' using errcode='42501'; end if;
 if p_principal is null then raise exception 'principal required' using errcode='42501'; end if;
 perform crm_private.require_artist_access(p_artist,'manage_automations');
 perform crm_private.require_active_artist(p_artist);
 if p_action is null or p_action not in ('discover_due','discover','observe','recover','prepare','cancel','reconcile') then
   return unavailable;
 end if;
 -- Today lane: bounded read-only upcoming 24 hours plus overdue pending
 -- work. No client text, names, admission, recovery or side effect.
 if p_action='discover_due' then
   perform crm_private.require_artist_access(p_artist,'view_sessions');
   if p_session is not null or p_job is not null or p_generation is not null
     or p_challenge is not null or p_revision is not null or p_attempt is not null
     or p_current_generation is not null or p_current_challenge is not null
     or p_current_revision is not null or p_refresh is not null
   then return unavailable; end if;
   select coalesce(jsonb_agg(jsonb_build_object('sessionId',q.session_id,'jobId',q.id,
     'scheduledAt',q.scheduled_at,'state','scheduled','channel','unresolved')
     order by q.scheduled_at,q.id),'[]'::jsonb) into discovery
   from (
     select j.id,j.session_id,j.scheduled_at
     from public.automation_jobs j join public.sessions s on s.id=j.session_id and s.artist_id=j.artist_id
     where j.artist_id=p_artist and j.action_type='send_client_message' and j.message_purpose='post_session_checkin'
       and s.status in ('confirmed','completed') and s.appointment_type='tattoo_session'
       and j.status='pending' and j.attempt_count=0 and j.lifecycle_revision=1
       and j.scheduled_at<=clock_timestamp()+interval '24 hours'
       and not exists(select 1 from public.automation_jobs other where other.artist_id=j.artist_id
         and other.session_id=j.session_id and other.message_purpose=j.message_purpose and other.id<>j.id)
       and not exists(select 1 from crm_private.lifecycle_manual_cancel_checkin_v1 d where d.artist_id=j.artist_id
         and d.session_id=j.session_id and d.purpose=j.message_purpose)
       and not exists(select 1 from public.email_messages m where m.automation_job_id=j.id)
       and not exists(select 1 from crm_private.lifecycle_whatsapp_payloads m where m.automation_job_id=j.id)
       and not exists(select 1 from crm_private.lifecycle_instagram_payloads m where m.automation_job_id=j.id)
     order by j.scheduled_at,j.id limit 21
   ) q;
   return jsonb_build_object('outcome','due','actorId',actor,'artistId',p_artist,
     'hasMore',jsonb_array_length(discovery)>20,
     'items',case when jsonb_array_length(discovery)>20 then discovery-20 else discovery end);
 end if;
 -- A bounded, read-only exact-session projection. Never infer delivery
 -- channel/status from rule templates or a truncated execution history.
 -- This response is not an admission or cancellation authorization.
 if p_action='discover' then
   if p_job is not null or p_generation is not null or p_challenge is not null
     or p_revision is not null or p_attempt is not null or p_current_generation is not null
     or p_current_challenge is not null or p_current_revision is not null or p_refresh is not null
     or not exists(select 1 from public.sessions s where s.id=p_session and s.artist_id=p_artist)
   then return unavailable; end if;
   select coalesce(jsonb_agg(q.item),'[]'::jsonb) into discovery
   from (
     select jsonb_build_object('jobId',j.id,'scheduledAt',j.scheduled_at,'channel','unresolved',
       'state',case
         when j.status='cancelled' and exists(
           select 1 from crm_private.lifecycle_manual_cancel_checkin_v1 d
           where d.artist_id=p_artist and d.session_id=p_session and d.job_id=j.id and d.purpose='post_session_checkin'
         ) then 'cancelled'
         when j.status='pending' and j.attempt_count=0 and j.lifecycle_revision=1
           and not exists(select 1 from public.email_messages m where m.automation_job_id=j.id)
           and not exists(select 1 from crm_private.lifecycle_whatsapp_payloads m where m.automation_job_id=j.id)
           and not exists(select 1 from crm_private.lifecycle_instagram_payloads m where m.automation_job_id=j.id)
         then 'scheduled'
         else 'unknown' end) as item
     from public.automation_jobs j
     where j.artist_id=p_artist and j.session_id=p_session
       and j.action_type='send_client_message' and j.message_purpose='post_session_checkin'
     order by j.id limit 2
   ) q;
   if jsonb_array_length(discovery)>1 then return unavailable; end if;
   return jsonb_build_object('outcome',case when jsonb_array_length(discovery)=0 then 'none' else 'discovered' end,
     'actorId',actor,'artistId',p_artist,'sessionId',p_session)
     ||case when jsonb_array_length(discovery)=1 then discovery->0 else '{}'::jsonb end;
 end if;
 -- The authoritative observation acquires the job, logical occurrence,
 -- session, rule and schedule locks; all admission actions use this order.
 observed:=crm_private.lifecycle_cancel_operation_checkin_v1(p_artist,p_session,p_job,'observe');
 current_rev:=observed->>'revision';
 if observed->>'outcome' not in ('observed','unsettled') or current_rev is null then return unavailable; end if;
 now_ms:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
 can_prepare:=coalesce((observed->>'can_cancel')::boolean,false);
 select * into current_a from crm_private.lifecycle_cancel_admission_checkin_v1 a
 where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session
 order by a.generation desc limit 1;
 -- Logical scope includes replacement jobs. Never let a different job
 -- revive an old admission or disclose another actor's reservation.
 select exists(select 1 from crm_private.lifecycle_cancel_operation_checkin_v1 o
 where o.artist_id=p_artist and o.session_id=p_session and o.outcome is null) into active_operation;
 select a.* into pending_a from crm_private.lifecycle_cancel_admission_checkin_v1 a
 join crm_private.lifecycle_cancel_attempt_binding_checkin_v1 b on b.actor_id=a.actor_id and b.client_attempt_id=a.client_attempt_id
 join crm_private.lifecycle_cancel_operation_checkin_v1 o on o.operation_id=b.operation_id
 where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session and a.job_id=p_job
 and a.principal_id=p_principal
 and o.actor_id=actor and o.artist_id=p_artist and o.session_id=p_session and o.job_id=p_job and o.outcome is null;
 -- A reservation for a different job in the logical occurrence is
 -- unresolved; do not admit a replacement on another job identity.
 if exists(select 1 from crm_private.lifecycle_cancel_operation_checkin_v1 o
 where o.artist_id=p_artist and o.session_id=p_session and o.job_id<>p_job and o.outcome is null)
 then can_prepare:=false; end if;
 if p_action='observe' then
   readback:=jsonb_build_object('outcome','observed','actorId',actor,'artistId',p_artist,
   'sessionId',p_session,'jobId',p_job,'currentRevision',current_rev,
   'scheduledAt',(select j.scheduled_at from public.automation_jobs j where j.id=p_job and j.artist_id=p_artist and j.session_id=p_session),
   'currentGeneration',coalesce(current_a.generation,0),'serverNow',now_ms,
   'canRecover',can_prepare or pending_a.client_attempt_id is not null,
   'recovery',case when pending_a.client_attempt_id is not null then 'pending'
                    when active_operation then 'unavailable' else 'clear' end);
   if pending_a.client_attempt_id is not null then
     readback:=readback||jsonb_build_object('originalAttempt',
       crm_private.lifecycle_admission_receipt_checkin_v1(pending_a)||
       jsonb_build_object('operationId',pending_a.client_attempt_id));
   end if;
   -- Independent current-admission readback for the authenticated client.
   -- Do not synthesize corroboration from the recovery response.
   if can_prepare and current_a.client_attempt_id is null
      and current_a.principal_id=p_principal and current_a.job_id=p_job and current_a.revision=current_rev
      and current_a.valid_until>now_ms then
     readback:=readback||jsonb_build_object('currentAdmission',
       crm_private.lifecycle_admission_receipt_checkin_v1(current_a));
   end if;
   -- Independent readback of a specific bound operation, never a settlement
   -- inferred from ordinary clear. Reuse the same locks and original identity.
   if p_attempt is not null and p_generation is not null and p_challenge is not null and p_revision is not null then
     select a.* into settled_a from crm_private.lifecycle_cancel_admission_checkin_v1 a
       join crm_private.lifecycle_cancel_attempt_binding_checkin_v1 b on b.actor_id=a.actor_id and b.client_attempt_id=a.client_attempt_id
       join crm_private.lifecycle_cancel_operation_checkin_v1 o on o.operation_id=b.operation_id
       where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session and a.job_id=p_job
       and a.principal_id=p_principal
       and a.generation=p_generation and a.challenge=p_challenge and a.revision=p_revision and a.client_attempt_id=p_attempt
       and o.actor_id=actor and o.artist_id=p_artist and o.session_id=p_session and o.job_id=p_job
       and o.revision=p_revision and o.outcome is not null;
     if found then
       select o.outcome into settled_outcome from crm_private.lifecycle_cancel_attempt_binding_checkin_v1 b
       join crm_private.lifecycle_cancel_operation_checkin_v1 o on o.operation_id=b.operation_id
       where b.actor_id=actor and b.client_attempt_id=p_attempt;
       if settled_outcome in ('cancelled','already_cancelled') then
         settled_outcome:='cancelled';
       elsif can_prepare and not active_operation then
         settled_outcome:='safe_to_confirm_again';
       else settled_outcome:=null;
       end if;
       if settled_outcome is not null then
         readback:=readback||jsonb_build_object('settlement',
           crm_private.lifecycle_admission_receipt_checkin_v1(settled_a)||
           jsonb_build_object('operationId',p_attempt,'outcome',settled_outcome,'currentRevision',current_rev));
       end if;
     end if;
   end if;
   return readback;
 end if;
 if p_action='recover' then
   if p_revision is distinct from current_rev or p_challenge is null
     or p_generation is distinct from coalesce(current_a.generation,0) then return unavailable; end if;
   if pending_a.client_attempt_id is not null then
     return jsonb_build_object('outcome','pending','challenge',p_challenge,'currentRevision',current_rev,
       'originalAttempt',crm_private.lifecycle_admission_receipt_checkin_v1(pending_a)||
         jsonb_build_object('operationId',pending_a.client_attempt_id));
   end if;
   -- Expired foreign reservations may be taken over only by a fresh prepare
   -- when the established reservation primitive explicitly permits it.
   if not can_prepare or exists(select 1 from crm_private.lifecycle_cancel_operation_checkin_v1 o
     where o.actor_id=actor and o.artist_id=p_artist and o.session_id=p_session and o.outcome is null)
     or coalesce(current_a.generation,0)>=256
      or exists(select 1 from crm_private.lifecycle_cancel_admission_checkin_v1 a
        where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session and a.challenge=p_challenge)
      then return unavailable; end if;
   insert into crm_private.lifecycle_cancel_admission_checkin_v1
     (actor_id,artist_id,session_id,generation,job_id,revision,challenge,valid_until,principal_id)
   values(actor,p_artist,p_session,coalesce(current_a.generation,0)+1,p_job,current_rev,p_challenge,
     now_ms+60000,p_principal) returning * into current_a; -- candidate 60s, policy not selected for release
   return crm_private.lifecycle_admission_receipt_checkin_v1(current_a)||
     jsonb_build_object('outcome','admitted','challenge',p_challenge,'serverNow',now_ms);
 end if;
 if p_attempt is null or p_generation is null or p_challenge is null then return unavailable; end if;
 select * into original_a from crm_private.lifecycle_cancel_admission_checkin_v1 a
 where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session
   and a.principal_id=p_principal
   and a.generation=p_generation and a.job_id=p_job and a.challenge=p_challenge and a.revision=p_revision;
 if not found then return unavailable; end if;
 if p_action='prepare' then
   if not can_prepare or current_a.generation is distinct from original_a.generation
      or original_a.client_attempt_id is not null or original_a.valid_until<=now_ms
      or p_revision is distinct from current_rev then return unavailable; end if;
   -- One transaction creates the existing binding and consumes its admission.
   -- A failure in either action rolls back both, including expired takeover.
   result:=crm_private.lifecycle_cancel_bound_attempt_checkin_v1(p_artist,p_session,p_job,'prepare',p_attempt,p_revision);
   if result->>'outcome' is distinct from 'prepared' then return unavailable; end if;
   update crm_private.lifecycle_cancel_admission_checkin_v1 a set client_attempt_id=p_attempt
   where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session and a.generation=p_generation;
   return crm_private.lifecycle_admission_receipt_checkin_v1(original_a)||
     jsonb_build_object('outcome','prepared','operationId',p_attempt);
 end if;
 if p_action='cancel' then
   if original_a.client_attempt_id is distinct from p_attempt then return unavailable; end if;
   result:=crm_private.lifecycle_cancel_bound_attempt_checkin_v1(p_artist,p_session,p_job,'cancel',p_attempt,p_revision);
   if result->>'client_attempt_id' is distinct from p_attempt::text or result->>'revision' is distinct from p_revision then
     return unavailable;
   end if;
   return crm_private.lifecycle_admission_receipt_checkin_v1(original_a)||
     jsonb_build_object('outcome',result->>'outcome','operationId',p_attempt);
 end if;
 if p_refresh is null or p_current_revision is distinct from current_rev then return unavailable; end if;
 if original_a.client_attempt_id is not null then
   if original_a.client_attempt_id is distinct from p_attempt then return unavailable; end if;
   result:=crm_private.lifecycle_cancel_bound_attempt_checkin_v1(p_artist,p_session,p_job,'reconcile',p_attempt,p_revision,p_current_revision,p_refresh);
   if result->>'client_attempt_id' is distinct from p_attempt::text or result->>'refresh_id' is distinct from p_refresh::text then
     return unavailable;
   end if;
   -- Bound settlement is distinct from unbound retirement. No new admission.
   return crm_private.lifecycle_admission_receipt_checkin_v1(original_a)||
     jsonb_build_object('outcome',result->>'outcome','operationId',p_attempt,'currentRevision',current_rev,'refreshId',p_refresh);
 end if;
 if not can_prepare or active_operation or current_a.generation<=original_a.generation
   or current_a.generation is distinct from p_current_generation
   or current_a.challenge is distinct from p_current_challenge
   or current_a.principal_id is distinct from p_principal
   or current_a.job_id is distinct from p_job or current_a.revision is distinct from current_rev
   or current_a.client_attempt_id is not null or current_a.valid_until<=now_ms
   or exists(select 1 from crm_private.lifecycle_cancel_attempt_binding_checkin_v1 b where b.actor_id=actor and b.client_attempt_id=p_attempt)
 then return unavailable; end if;
 -- Read-only correlation; the local exact CAS, not this receipt, consumes
 -- the named pending record. An older generation cannot prepare again.
 return jsonb_build_object('outcome','retired_admission','refreshId',p_refresh,
   'retiredAttempt',crm_private.lifecycle_admission_receipt_checkin_v1(original_a)||jsonb_build_object('operationId',p_attempt),
   'currentAdmission',crm_private.lifecycle_admission_receipt_checkin_v1(current_a));
end;
$admitted$;
revoke all on function crm_private.lifecycle_cancel_admitted_core_checkin_v1(uuid,uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)
 from public,anon,authenticated,service_role;

-- Same browser contract as before; the model cannot supply a principal.
create function public.manage_scheduled_checkin_cancellation(
 p_artist uuid,p_session uuid,p_job uuid,p_action text,
 p_generation bigint default null,p_challenge uuid default null,p_revision text default null,
 p_attempt uuid default null,p_current_generation bigint default null,p_current_challenge uuid default null,
 p_current_revision text default null,p_refresh uuid default null
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,crm_private as $browser$
declare active boolean;
begin
 if auth.uid() is null then raise exception 'operator sign-in required' using errcode='42501'; end if;
 if coalesce(auth.jwt() ? 'client_id',false) then
   raise exception 'check-in cancellation is not enabled for OAuth clients' using errcode='42501';
 end if;
 -- A false, missing or concurrently changing gate must not touch the core.
 begin
   select enabled into active from crm_private.checkin_browser_activation
   where singleton for share nowait;
 exception when lock_not_available then
   return jsonb_build_object('outcome','unavailable');
 end;
 if active is distinct from true then return jsonb_build_object('outcome','unavailable'); end if;
 return crm_private.lifecycle_cancel_admitted_core_checkin_v1(
   '00000000-0000-0000-0000-000000000000',p_artist,p_session,p_job,p_action,
   p_generation,p_challenge,p_revision,p_attempt,p_current_generation,p_current_challenge,p_current_revision,p_refresh);
end
$browser$;
revoke all on function public.manage_scheduled_checkin_cancellation(uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)
 from public,anon,authenticated,service_role;
-- No EXECUTE grant while dormant. The reviewed activation migration grants it.


-- Initial migration is dormant. Future activation must enable ALL writer
-- triggers and backfill artist generations in the same reviewed transaction.
-- Disabling the RPC afterwards must NOT disable the writer fences.
alter table public.automation_jobs disable trigger lifecycle_cancel_checkin_v1_fence;
alter table public.sessions disable trigger lifecycle_schedule_generation_checkin_v1;
alter table public.artists disable trigger lifecycle_timezone_generation_checkin_v1;
alter table public.automation_jobs disable trigger zz_lifecycle_job_witness_checkin_v1;
alter table public.automation_rules disable trigger zz_lifecycle_rule_witness_checkin_v1;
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
       ('public.automation_jobs'::regclass,'lifecycle_cancel_checkin_v1_fence'),
       ('public.sessions'::regclass,'lifecycle_schedule_generation_checkin_v1'),
       ('public.artists'::regclass,'lifecycle_timezone_generation_checkin_v1'),
       ('public.automation_jobs'::regclass,'zz_lifecycle_job_witness_checkin_v1'),
       ('public.automation_rules'::regclass,'zz_lifecycle_rule_witness_checkin_v1')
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
