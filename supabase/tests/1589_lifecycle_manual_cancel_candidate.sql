-- #1589 first manual cancellation API candidate: rollback-only prototype.
-- This function is intentionally NOT a migration. CI runs it against the
-- isolated migrated database, never on production. Only pre-enqueue work
-- is in scope. The candidate records a durable logical cancellation and
-- demonstrates materialisation/retry fencing. Multi-connection lock testing,
-- retention, downstream delivery and promotion remain open.
begin;
select no_plan();

-- A session/purpose decision is independent of rule UUID and revision.
-- Intentionally transaction-local DDL: do not apply this to production.
create table crm_private.lifecycle_manual_cancel_candidate (
  artist_id uuid not null,
  session_id uuid not null,
  purpose text not null check (purpose='post_session_checkin'),
  job_id uuid not null,
  actor_id uuid not null,
  reason text not null check (reason in ('operator_requested','client_already_updated')),
  cancelled_at timestamptz not null default now(),
  primary key (artist_id,session_id,purpose)
);
alter table crm_private.lifecycle_manual_cancel_candidate enable row level security;
revoke all on crm_private.lifecycle_manual_cancel_candidate from public,anon,authenticated,service_role;

-- Shared, namespaced transaction lock for the exact logical occurrence.
create function crm_private.lifecycle_cancel_candidate_lock(p_artist uuid,p_session uuid,p_purpose text)
returns bigint language sql immutable
set search_path=pg_catalog as $lock$
 select hashtextextended('lifecycle-cancel-candidate:' || p_artist::text || ':' || p_session::text || ':' || p_purpose,0)
$lock$;
revoke all on function crm_private.lifecycle_cancel_candidate_lock(uuid,uuid,text)
 from public,anon,authenticated,service_role;

create function crm_private.fence_lifecycle_cancel_candidate()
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
  if not pg_try_advisory_xact_lock(crm_private.lifecycle_cancel_candidate_lock(new.artist_id,new.session_id,new.message_purpose)) then
    raise exception 'lifecycle occurrence decision busy' using errcode='40001';
  end if;
  select d.cancelled_at into v_cancelled_at
  from crm_private.lifecycle_manual_cancel_candidate d
  where d.artist_id=new.artist_id and d.session_id=new.session_id and d.purpose=new.message_purpose;
  if found then
    new.status:='cancelled';
    new.cancelled_at:=v_cancelled_at;
    new.last_error_category:=null;
  end if;
  return new;
end;
$fence$;
revoke all on function crm_private.fence_lifecycle_cancel_candidate()
 from public,anon,authenticated,service_role;
create trigger lifecycle_cancel_candidate_fence
before insert or update of status,artist_id,session_id,message_purpose
on public.automation_jobs for each row execute function crm_private.fence_lifecycle_cancel_candidate();

-- Rollback-only schedule generation. Unlike a block snapshot, this
-- advances even if a later edit restores exactly the previous dates.
-- Coarse artist scope deliberately invalidates unrelated confirmations.
-- Existing schedule writers are affected ONLY in this disposable test.
create table crm_private.lifecycle_schedule_generation_candidate (
 artist_id uuid primary key,
 generation bigint not null check (generation>0)
);
alter table crm_private.lifecycle_schedule_generation_candidate enable row level security;
revoke all on crm_private.lifecycle_schedule_generation_candidate from public,anon,authenticated,service_role;

create function crm_private.bump_lifecycle_schedule_generation_candidate()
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
     perform 1 from crm_private.lifecycle_schedule_generation_candidate g
     where g.artist_id=a for update nowait;
   exception when lock_not_available then
     raise exception 'lifecycle schedule generation busy' using errcode='40001';
   end;
   insert into crm_private.lifecycle_schedule_generation_candidate as g(artist_id,generation)
   values(a,1) on conflict(artist_id) do update set generation=g.generation+1;
 end loop;
 return null;
end;
$epoch$;
revoke all on function crm_private.bump_lifecycle_schedule_generation_candidate()
 from public,anon,authenticated,service_role;
create trigger lifecycle_schedule_generation_candidate
after insert or delete or update
on public.sessions for each row execute function crm_private.bump_lifecycle_schedule_generation_candidate();
create trigger lifecycle_timezone_generation_candidate
after update of timezone on public.artists
for each row execute function crm_private.bump_lifecycle_schedule_generation_candidate();

-- Install writer triggers before the backfill; CREATE TRIGGER takes
-- table locks retained to commit. Never overwrite a generation.
insert into crm_private.lifecycle_schedule_generation_candidate(artist_id,generation)
select id,1 from public.artists on conflict(artist_id) do nothing;

-- Rollback-only row-local revision witness for job/rule ABA. Existing
-- updated_at uses transaction time and rule version excludes is_enabled.
-- A private noncycling sequence avoids a second row lock and does not
-- recycle a witness on reinsert of a row with the same UUID. Gaps are OK.
-- The witness is included in the existing locked full-row revision hash.
-- No installed table shape, sequence privilege or trigger is changed.
create sequence crm_private.lifecycle_job_rule_witness_candidate as bigint no cycle;
revoke all on sequence crm_private.lifecycle_job_rule_witness_candidate
 from public,anon,authenticated,service_role;
alter table public.automation_jobs add column lifecycle_witness_candidate bigint not null default 0;
alter table public.automation_rules add column lifecycle_witness_candidate bigint not null default 0;
create function crm_private.bump_lifecycle_job_rule_witness_candidate()
returns trigger language plpgsql security definer
set search_path=pg_catalog,crm_private as $witness$
begin
 if new.message_purpose='post_session_checkin' then
   new.lifecycle_witness_candidate:=nextval('crm_private.lifecycle_job_rule_witness_candidate'::regclass);
 elsif tg_op='UPDATE' then
   if old.message_purpose='post_session_checkin' then
     new.lifecycle_witness_candidate:=nextval('crm_private.lifecycle_job_rule_witness_candidate'::regclass);
   else
     new.lifecycle_witness_candidate:=old.lifecycle_witness_candidate;
   end if;
 else
   new.lifecycle_witness_candidate:=0;
 end if;
 return new;
end;
$witness$;
revoke all on function crm_private.bump_lifecycle_job_rule_witness_candidate()
 from public,anon,authenticated,service_role;
create trigger zz_lifecycle_job_witness_candidate
before insert or update on public.automation_jobs
for each row execute function crm_private.bump_lifecycle_job_rule_witness_candidate();
create trigger zz_lifecycle_rule_witness_candidate
before insert or update on public.automation_rules
for each row execute function crm_private.bump_lifecycle_job_rule_witness_candidate();

-- Test-only block-aware preflight. Same artist schedule lock as the
-- executor; never wait behind a different member's schedule/status edit.
-- A future confirmed final day may be explicitly cancelled in advance.
-- A completed block must satisfy the canonical dispatch disposition.
create function crm_private.lifecycle_cancel_block_candidate(p_artist uuid,p_session uuid,p_job uuid)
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
   from crm_private.lifecycle_schedule_generation_candidate g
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
   'eligible',coalesce(anchor=p_session and expected>0 and (
     (target_status='completed' and disposition='eligible')
     or (target_status='confirmed' and disposition='defer')),false));
end;
$block$;
revoke all on function crm_private.lifecycle_cancel_block_candidate(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;

create function public.cancel_pending_lifecycle_job_candidate(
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
  if not pg_try_advisory_xact_lock(crm_private.lifecycle_cancel_candidate_lock(j.artist_id,j.session_id,j.message_purpose)) then
    return jsonb_build_object('outcome','too_late_or_uncertain');
  end if;
  -- A recorded decision makes replay stable even after new terminal revisions.
  if exists(select 1 from crm_private.lifecycle_manual_cancel_candidate d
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
  v_block:=crm_private.lifecycle_cancel_block_candidate(j.artist_id,j.session_id,j.id);
  if v_block is null or (v_block->>'eligible') is distinct from 'true' then
    return jsonb_build_object('outcome','too_late_or_uncertain');
  end if;
  insert into crm_private.lifecycle_manual_cancel_candidate(artist_id,session_id,purpose,job_id,actor_id,reason)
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
revoke all on function public.cancel_pending_lifecycle_job_candidate(uuid,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function public.cancel_pending_lifecycle_job_candidate(uuid,uuid,text) to authenticated;

-- Receipt protocol candidate: reserve before submitting the cancellation.
-- This is rollback-only, not an exposed production API. The original
-- primitive is retained for the earlier concurrency tests only.
create table crm_private.lifecycle_cancel_operation_candidate (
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
create unique index lifecycle_cancel_one_unsettled_candidate
on crm_private.lifecycle_cancel_operation_candidate(artist_id,session_id,job_id)
where outcome is null;
alter table crm_private.lifecycle_cancel_operation_candidate enable row level security;
revoke all on crm_private.lifecycle_cancel_operation_candidate from public,anon,authenticated,service_role;

create function public.lifecycle_cancel_operation_candidate(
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
 o crm_private.lifecycle_cancel_operation_candidate%rowtype;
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
   if not pg_try_advisory_xact_lock(crm_private.lifecycle_cancel_candidate_lock(p_artist,p_session,j.message_purpose)) then
     return jsonb_build_object('outcome','too_late_or_uncertain');
   end if;
   select * into s from public.sessions a where a.id=p_session and a.artist_id=p_artist for share nowait;
   if not found then return jsonb_build_object('outcome','not_available'); end if;
   select * into r from public.automation_rules a where a.id=j.rule_id and a.artist_id=p_artist for share nowait;
   if not found then return jsonb_build_object('outcome','not_available'); end if;
 exception when lock_not_available then return jsonb_build_object('outcome','too_late_or_uncertain');
 end;
 block_context:=crm_private.lifecycle_cancel_block_candidate(p_artist,p_session,p_job);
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
   and not exists(select 1 from crm_private.lifecycle_manual_cancel_candidate d where d.artist_id=p_artist and d.session_id=p_session and d.purpose=j.message_purpose)
   and not exists(select 1 from public.automation_jobs a where a.artist_id=p_artist and a.session_id=p_session and a.message_purpose=j.message_purpose and a.id<>p_job)
   and not exists(select 1 from public.email_messages m where m.automation_job_id=p_job)
   and not exists(select 1 from crm_private.lifecycle_whatsapp_payloads m where m.automation_job_id=p_job)
   and not exists(select 1 from crm_private.lifecycle_instagram_payloads m where m.automation_job_id=p_job);
 if p_action in ('observe','prepare') then
   select * into o from crm_private.lifecycle_cancel_operation_candidate a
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
     update crm_private.lifecycle_cancel_operation_candidate a set outcome='abandoned',settled_at=now_locked
     where a.operation_id=o.operation_id and a.outcome is null;
   end if;
   insert into crm_private.lifecycle_cancel_operation_candidate(artist_id,session_id,job_id,actor_id,revision,reason)
   values(p_artist,p_session,p_job,actor,revision,reason_code) returning * into o;
   return jsonb_build_object('outcome','prepared','operation_id',o.operation_id,'revision',revision);
 end if;
 select * into o from crm_private.lifecycle_cancel_operation_candidate a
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
     result:=public.cancel_pending_lifecycle_job_candidate(p_artist,p_job,o.reason)->>'outcome';
     if result not in ('cancelled','already_cancelled','too_late_or_uncertain') then result:='too_late_or_uncertain'; end if;
   end if;
   update crm_private.lifecycle_cancel_operation_candidate a set outcome=result,settled_at=greatest(a.created_at,clock_timestamp())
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
   update crm_private.lifecycle_cancel_operation_candidate a set outcome='abandoned',settled_at=greatest(a.created_at,clock_timestamp())
   where a.operation_id=o.operation_id;
 end if;
 return jsonb_build_object('outcome',case when eligible then 'safe_to_confirm_again' else 'still_uncertain' end,
    'operation_id',o.operation_id,'revision',o.revision,'current_revision',revision);
end;
$receipt$;
revoke all on function public.lifecycle_cancel_operation_candidate(uuid,uuid,uuid,text,text,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function public.lifecycle_cancel_operation_candidate(uuid,uuid,uuid,text,text,uuid,text) to authenticated;

-- Test-only public-facing adapter contract. The client generates one attempt
-- before prepare. A committed prepare and its mapping are inseparable.
-- Legacy primitive above remains a rollback-only test seam, not an API to mount.
create table crm_private.lifecycle_cancel_attempt_binding_candidate (
 actor_id uuid not null,
 client_attempt_id uuid not null,
 artist_id uuid not null,
 session_id uuid not null,
 job_id uuid not null,
 original_revision text not null,
 operation_id uuid not null unique references crm_private.lifecycle_cancel_operation_candidate(operation_id),
 reason text not null check (reason in ('operator_requested','client_already_updated')),
 primary key (actor_id,client_attempt_id)
);
alter table crm_private.lifecycle_cancel_attempt_binding_candidate enable row level security;
revoke all on crm_private.lifecycle_cancel_attempt_binding_candidate from public,anon,authenticated,service_role;

create function public.lifecycle_cancel_bound_attempt_candidate(
 p_artist uuid,p_session uuid,p_job uuid,p_action text,p_client_attempt uuid,
 p_original_revision text,p_current_revision text default null,p_refresh uuid default null,p_reason text default null
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $binding$
declare
 b crm_private.lifecycle_cancel_attempt_binding_candidate%rowtype;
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
 select * into b from crm_private.lifecycle_cancel_attempt_binding_candidate a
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
     receipt:=public.lifecycle_cancel_operation_candidate(p_artist,p_session,p_job,'prepare',p_original_revision,null,reason_code);
     if receipt->>'outcome' is distinct from 'prepared'
        or receipt->>'revision' is distinct from p_original_revision then
       return jsonb_build_object('outcome','still_uncertain');
     end if;
     operation:=(receipt->>'operation_id')::uuid;
     if operation is null then raise exception 'missing operation in prepared receipt'; end if;
     insert into crm_private.lifecycle_cancel_attempt_binding_candidate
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
   receipt:=public.lifecycle_cancel_operation_candidate(p_artist,p_session,p_job,'cancel',b.original_revision,b.operation_id,b.reason);
   if receipt->>'operation_id' is distinct from b.operation_id::text
      or receipt->>'revision' is distinct from b.original_revision then
     return jsonb_build_object('outcome','still_uncertain');
   end if;
   return jsonb_build_object('outcome',receipt->>'outcome','client_attempt_id',p_client_attempt,'revision',b.original_revision);
 end if;
 if p_refresh is null or nullif(p_current_revision,'') is null then
   return jsonb_build_object('outcome','still_uncertain');
 end if;
 receipt:=public.lifecycle_cancel_operation_candidate(p_artist,p_session,p_job,'reconcile',p_current_revision,b.operation_id,b.reason);
 if receipt->>'operation_id' is distinct from b.operation_id::text
    or receipt->>'revision' is distinct from b.original_revision
    or receipt->>'current_revision' is distinct from p_current_revision
    or receipt->>'outcome' not in ('safe_to_confirm_again','cancelled','still_uncertain') then
   return jsonb_build_object('outcome','still_uncertain');
 end if;
 -- The bound operation was validated under the occurrence lock. An old
 -- settled operation cannot re-arm an occurrence reserved by someone else.
 if receipt->>'outcome'='safe_to_confirm_again' and exists (
   select 1 from crm_private.lifecycle_cancel_operation_candidate a
   where a.artist_id=p_artist and a.session_id=p_session and a.job_id=p_job
     and a.operation_id<>b.operation_id and a.outcome is null
 ) then return jsonb_build_object('outcome','still_uncertain'); end if;
 return jsonb_build_object('outcome',receipt->>'outcome','artist_id',p_artist,'session_id',p_session,'job_id',p_job,
   'client_attempt_id',p_client_attempt,'revision',b.original_revision,'current_revision',p_current_revision,'refresh_id',p_refresh);
end;
$binding$;
revoke all on function public.lifecycle_cancel_bound_attempt_candidate(uuid,uuid,uuid,text,uuid,text,text,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function public.lifecycle_cancel_bound_attempt_candidate(uuid,uuid,uuid,text,uuid,text,text,uuid,text) to authenticated;

-- Read-only remount contract. No server reservation ID leaves this boundary.
-- "clear" means no blocking committed reservation was observed under lock;
-- it is NOT evidence that a previously transmitted request cannot arrive.
-- The future caller must also restore any durable local in-flight attempt
-- journal written before transmission; absent/unknown journal fails closed.
create function public.lifecycle_cancel_bound_observation_candidate(
 p_artist uuid,p_session uuid,p_job uuid
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $observation$
declare
 observed jsonb;
 actor uuid:=auth.uid();
 b crm_private.lifecycle_cancel_attempt_binding_candidate%rowtype;
begin
 if actor is null then raise exception 'operator sign-in required' using errcode='42501'; end if;
 perform crm_private.require_artist_access(p_artist,'manage_automations');
 perform crm_private.require_active_artist(p_artist);
 -- This acquires and retains the occurrence lock until transaction end.
 -- Never make an independent unlocked lookup before this read.
 observed:=public.lifecycle_cancel_operation_candidate(p_artist,p_session,p_job,'observe');
 if observed->>'outcome' not in ('observed','unsettled')
    or nullif(observed->>'revision','') is null then
   return jsonb_build_object('recovery','unavailable','can_cancel',false);
 end if;
 select a.* into b from crm_private.lifecycle_cancel_attempt_binding_candidate a
 join crm_private.lifecycle_cancel_operation_candidate o on o.operation_id=a.operation_id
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
revoke all on function public.lifecycle_cancel_bound_observation_candidate(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.lifecycle_cancel_bound_observation_candidate(uuid,uuid,uuid) to authenticated;

-- Rollback-only admission gate. The existing public candidate primitives
-- remain accessible solely for earlier test scenarios. This is NOT a migration.
-- Any installed version must expose only the fenced contract; old unfenced
-- prepare/cancel functions must remain private implementation details.
create table crm_private.lifecycle_cancel_admission_candidate (
 actor_id uuid not null,
 artist_id uuid not null,
 session_id uuid not null,
 generation bigint not null check (generation between 1 and 9007199254740991),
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
 foreign key(actor_id,client_attempt_id) references crm_private.lifecycle_cancel_attempt_binding_candidate(actor_id,client_attempt_id)
);
alter table crm_private.lifecycle_cancel_admission_candidate enable row level security;
revoke all on crm_private.lifecycle_cancel_admission_candidate from public,anon,authenticated,service_role;

create function crm_private.lifecycle_admission_receipt_candidate(a crm_private.lifecycle_cancel_admission_candidate)
returns jsonb language sql stable
set search_path=pg_catalog,crm_private
as $admission_receipt$
 select jsonb_build_object('actorId',a.actor_id,'artistId',a.artist_id,'sessionId',a.session_id,
 'jobId',a.job_id,'generation',a.generation,'revision',a.revision,'admissionChallenge',a.challenge,'validUntil',a.valid_until)
$admission_receipt$;
revoke all on function crm_private.lifecycle_admission_receipt_candidate(crm_private.lifecycle_cancel_admission_candidate)
 from public,anon,authenticated,service_role;

create function crm_private.lifecycle_cancel_admitted_core_candidate(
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
 current_a crm_private.lifecycle_cancel_admission_candidate%rowtype;
 original_a crm_private.lifecycle_cancel_admission_candidate%rowtype;
 pending_a crm_private.lifecycle_cancel_admission_candidate%rowtype;
 discovery jsonb;
 settled_a crm_private.lifecycle_cancel_admission_candidate%rowtype;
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
       and not exists(select 1 from crm_private.lifecycle_manual_cancel_candidate d where d.artist_id=j.artist_id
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
           select 1 from crm_private.lifecycle_manual_cancel_candidate d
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
 observed:=public.lifecycle_cancel_operation_candidate(p_artist,p_session,p_job,'observe');
 current_rev:=observed->>'revision';
 if observed->>'outcome' not in ('observed','unsettled') or current_rev is null then return unavailable; end if;
 now_ms:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
 can_prepare:=coalesce((observed->>'can_cancel')::boolean,false);
 select * into current_a from crm_private.lifecycle_cancel_admission_candidate a
 where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session
 order by a.generation desc limit 1;
 -- Logical scope includes replacement jobs. Never let a different job
 -- revive an old admission or disclose another actor's reservation.
 select exists(select 1 from crm_private.lifecycle_cancel_operation_candidate o
 where o.artist_id=p_artist and o.session_id=p_session and o.outcome is null) into active_operation;
 select a.* into pending_a from crm_private.lifecycle_cancel_admission_candidate a
 join crm_private.lifecycle_cancel_attempt_binding_candidate b on b.actor_id=a.actor_id and b.client_attempt_id=a.client_attempt_id
 join crm_private.lifecycle_cancel_operation_candidate o on o.operation_id=b.operation_id
 where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session and a.job_id=p_job
 and a.principal_id=p_principal
 and o.actor_id=actor and o.artist_id=p_artist and o.session_id=p_session and o.job_id=p_job and o.outcome is null;
 -- A reservation for a different job in the logical occurrence is
 -- unresolved; do not admit a replacement on another job identity.
 if exists(select 1 from crm_private.lifecycle_cancel_operation_candidate o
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
       crm_private.lifecycle_admission_receipt_candidate(pending_a)||
       jsonb_build_object('operationId',pending_a.client_attempt_id));
   end if;
   -- Independent current-admission readback for the authenticated client.
   -- Do not synthesize corroboration from the recovery response.
   if can_prepare and current_a.client_attempt_id is null
      and current_a.principal_id=p_principal and current_a.job_id=p_job and current_a.revision=current_rev
      and current_a.valid_until>now_ms then
     readback:=readback||jsonb_build_object('currentAdmission',
       crm_private.lifecycle_admission_receipt_candidate(current_a));
   end if;
   -- Independent readback of a specific bound operation, never a settlement
   -- inferred from ordinary clear. Reuse the same locks and original identity.
   if p_attempt is not null and p_generation is not null and p_challenge is not null and p_revision is not null then
     select a.* into settled_a from crm_private.lifecycle_cancel_admission_candidate a
       join crm_private.lifecycle_cancel_attempt_binding_candidate b on b.actor_id=a.actor_id and b.client_attempt_id=a.client_attempt_id
       join crm_private.lifecycle_cancel_operation_candidate o on o.operation_id=b.operation_id
       where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session and a.job_id=p_job
       and a.principal_id=p_principal
       and a.generation=p_generation and a.challenge=p_challenge and a.revision=p_revision and a.client_attempt_id=p_attempt
       and o.actor_id=actor and o.artist_id=p_artist and o.session_id=p_session and o.job_id=p_job
       and o.revision=p_revision and o.outcome is not null;
     if found then
       select o.outcome into settled_outcome from crm_private.lifecycle_cancel_attempt_binding_candidate b
       join crm_private.lifecycle_cancel_operation_candidate o on o.operation_id=b.operation_id
       where b.actor_id=actor and b.client_attempt_id=p_attempt;
       if settled_outcome in ('cancelled','already_cancelled') then
         settled_outcome:='cancelled';
       elsif can_prepare and not active_operation then
         settled_outcome:='safe_to_confirm_again';
       else settled_outcome:=null;
       end if;
       if settled_outcome is not null then
         readback:=readback||jsonb_build_object('settlement',
           crm_private.lifecycle_admission_receipt_candidate(settled_a)||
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
       'originalAttempt',crm_private.lifecycle_admission_receipt_candidate(pending_a)||
         jsonb_build_object('operationId',pending_a.client_attempt_id));
   end if;
   -- Expired foreign reservations may be taken over only by a fresh prepare
   -- when the established reservation primitive explicitly permits it.
   if not can_prepare or exists(select 1 from crm_private.lifecycle_cancel_operation_candidate o
     where o.actor_id=actor and o.artist_id=p_artist and o.session_id=p_session and o.outcome is null)
     or coalesce(current_a.generation,0)>=9007199254740991
      or exists(select 1 from crm_private.lifecycle_cancel_admission_candidate a
        where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session and a.challenge=p_challenge)
      then return unavailable; end if;
   insert into crm_private.lifecycle_cancel_admission_candidate
     (actor_id,artist_id,session_id,generation,job_id,revision,challenge,valid_until,principal_id)
   values(actor,p_artist,p_session,coalesce(current_a.generation,0)+1,p_job,current_rev,p_challenge,
     now_ms+60000,p_principal) returning * into current_a; -- candidate 60s, policy not selected for release
   return crm_private.lifecycle_admission_receipt_candidate(current_a)||
     jsonb_build_object('outcome','admitted','challenge',p_challenge,'serverNow',now_ms);
 end if;
 if p_attempt is null or p_generation is null or p_challenge is null then return unavailable; end if;
 select * into original_a from crm_private.lifecycle_cancel_admission_candidate a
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
   result:=public.lifecycle_cancel_bound_attempt_candidate(p_artist,p_session,p_job,'prepare',p_attempt,p_revision);
   if result->>'outcome' is distinct from 'prepared' then return unavailable; end if;
   update crm_private.lifecycle_cancel_admission_candidate a set client_attempt_id=p_attempt
   where a.actor_id=actor and a.artist_id=p_artist and a.session_id=p_session and a.generation=p_generation;
   return crm_private.lifecycle_admission_receipt_candidate(original_a)||
     jsonb_build_object('outcome','prepared','operationId',p_attempt);
 end if;
 if p_action='cancel' then
   if original_a.client_attempt_id is distinct from p_attempt then return unavailable; end if;
   result:=public.lifecycle_cancel_bound_attempt_candidate(p_artist,p_session,p_job,'cancel',p_attempt,p_revision);
   if result->>'client_attempt_id' is distinct from p_attempt::text or result->>'revision' is distinct from p_revision then
     return unavailable;
   end if;
   return crm_private.lifecycle_admission_receipt_candidate(original_a)||
     jsonb_build_object('outcome',result->>'outcome','operationId',p_attempt);
 end if;
 if p_refresh is null or p_current_revision is distinct from current_rev then return unavailable; end if;
 if original_a.client_attempt_id is not null then
   if original_a.client_attempt_id is distinct from p_attempt then return unavailable; end if;
   result:=public.lifecycle_cancel_bound_attempt_candidate(p_artist,p_session,p_job,'reconcile',p_attempt,p_revision,p_current_revision,p_refresh);
   if result->>'client_attempt_id' is distinct from p_attempt::text or result->>'refresh_id' is distinct from p_refresh::text then
     return unavailable;
   end if;
   -- Bound settlement is distinct from unbound retirement. No new admission.
   return crm_private.lifecycle_admission_receipt_candidate(original_a)||
     jsonb_build_object('outcome',result->>'outcome','operationId',p_attempt,'currentRevision',current_rev,'refreshId',p_refresh);
 end if;
 if not can_prepare or active_operation or current_a.generation<=original_a.generation
   or current_a.generation is distinct from p_current_generation
   or current_a.challenge is distinct from p_current_challenge
   or current_a.principal_id is distinct from p_principal
   or current_a.job_id is distinct from p_job or current_a.revision is distinct from current_rev
   or current_a.client_attempt_id is not null or current_a.valid_until<=now_ms
   or exists(select 1 from crm_private.lifecycle_cancel_attempt_binding_candidate b where b.actor_id=actor and b.client_attempt_id=p_attempt)
 then return unavailable; end if;
 -- Read-only correlation; the local exact CAS, not this receipt, consumes
 -- the named pending record. An older generation cannot prepare again.
 return jsonb_build_object('outcome','retired_admission','refreshId',p_refresh,
   'retiredAttempt',crm_private.lifecycle_admission_receipt_candidate(original_a)||jsonb_build_object('operationId',p_attempt),
   'currentAdmission',crm_private.lifecycle_admission_receipt_candidate(current_a));
end;
$admitted$;
revoke all on function crm_private.lifecycle_cancel_admitted_core_candidate(uuid,uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)
 from public,anon,authenticated,service_role;

-- Same browser contract as before; the model cannot supply a principal.
create function public.lifecycle_cancel_admitted_candidate(
 p_artist uuid,p_session uuid,p_job uuid,p_action text,
 p_generation bigint default null,p_challenge uuid default null,p_revision text default null,
 p_attempt uuid default null,p_current_generation bigint default null,p_current_challenge uuid default null,
 p_current_revision text default null,p_refresh uuid default null
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,crm_private as $browser$
begin
 if coalesce(auth.jwt() ? 'client_id',false) then
   raise exception 'check-in cancellation is not enabled for OAuth clients' using errcode='42501';
 end if;
 return crm_private.lifecycle_cancel_admitted_core_candidate(
   '00000000-0000-0000-0000-000000000000',p_artist,p_session,p_job,p_action,
   p_generation,p_challenge,p_revision,p_attempt,p_current_generation,p_current_challenge,p_current_revision,p_refresh);
end
$browser$;
revoke all on function public.lifecycle_cancel_admitted_candidate(uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.lifecycle_cancel_admitted_candidate(uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid) to authenticated;

-- Candidate grant: exact registered profile-bound application, human and
-- Artist. No rows are seeded and no grant-management or activation RPC exists.
-- Rotating the grant UUID invalidates every receipt issued under the old grant.
create table crm_private.lifecycle_checkin_plugin_grant_candidate (
 gpt_client_id uuid not null references crm_private.gpt_action_clients(id),
 profile_id uuid not null references public.profiles(id),
 artist_id uuid not null references public.artists(id),
 grant_id uuid not null unique default gen_random_uuid()
   check(grant_id<>'00000000-0000-0000-0000-000000000000'),
 can_read boolean not null default false,
 can_cancel boolean not null default false check(not can_cancel or can_read),
 primary key(gpt_client_id,profile_id,artist_id)
);
create function crm_private.rotate_checkin_plugin_grant_candidate() returns trigger
language plpgsql set search_path=pg_catalog as $rotate$
begin
 new.grant_id:=gen_random_uuid();
 return new;
end
$rotate$;
revoke all on function crm_private.rotate_checkin_plugin_grant_candidate() from public,anon,authenticated,service_role;
create trigger rotate_checkin_plugin_grant_candidate before update on crm_private.lifecycle_checkin_plugin_grant_candidate
for each row execute function crm_private.rotate_checkin_plugin_grant_candidate();
alter table crm_private.lifecycle_checkin_plugin_grant_candidate enable row level security;
revoke all on crm_private.lifecycle_checkin_plugin_grant_candidate from public,anon,authenticated,service_role;

-- Test-only plugin contract. The promotion renderer keeps this PRIVATE until
-- the OAuth grant lifecycle and actual user-confirmed tool invocation are
-- independently reviewed. No caller-selected artist, actor, or principal.
create function public.lifecycle_checkin_plugin_candidate(
 p_session uuid,p_job uuid,p_action text,p_generation bigint default null,
 p_challenge uuid default null,p_revision text default null,p_attempt uuid default null
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,crm_private as $plugin$
declare
 ctx record;
 grant_row crm_private.lifecycle_checkin_plugin_grant_candidate%rowtype;
 selected uuid;
 result jsonb;
 prepared jsonb;
 unavailable constant jsonb:=jsonb_build_object('outcome','unavailable');
begin
 if p_action is null or p_action not in ('discover','observe','preview','confirm','status')
 then return unavailable; end if;
 select * into ctx from crm_private.require_gpt_client_context();
 if ctx.binding_mode is distinct from 'profile' then
   raise exception 'profile-bound OAuth client required' using errcode='42501';
 end if;
 -- A concurrent registration, selection or grant change is inconclusive.
 -- Never treat lock contention as a terminal receipt or retry confirmation.
 begin
   -- Lock the exact registration and persisted artist selector. Re-resolve
   -- after locking to avoid stale context or a disabled registration.
   perform 1 from crm_private.gpt_action_clients c
   where c.id=ctx.gpt_client_id and c.is_active for share nowait;
   if not found then raise exception 'OAuth registration unavailable' using errcode='42501'; end if;
   select a.artist_id into selected from crm_private.gpt_profile_artist_contexts a
   where a.gpt_client_id=ctx.gpt_client_id and a.profile_id=auth.uid() for share nowait;
   if selected is distinct from ctx.artist_id then
     raise exception 'explicit Artist context required' using errcode='42501';
   end if;
   select * into ctx from crm_private.require_gpt_client_context();
   if ctx.artist_id is distinct from selected or ctx.binding_mode is distinct from 'profile' then
     raise exception 'OAuth context changed' using errcode='42501';
   end if;
   perform crm_private.require_artist_access(selected,'view_sessions');
   perform crm_private.require_artist_access(selected,'manage_automations');
   select * into grant_row from crm_private.lifecycle_checkin_plugin_grant_candidate g
   where g.gpt_client_id=ctx.gpt_client_id and g.profile_id=auth.uid() and g.artist_id=selected
   for share nowait;
   if not found or not grant_row.can_read or (p_action in ('preview','confirm') and not grant_row.can_cancel) then
     raise exception 'scoped check-in grant required' using errcode='42501';
   end if;
 exception when lock_not_available then
   return unavailable;
 end;
 if p_action='discover' then
   if p_job is not null or p_generation is not null or p_challenge is not null or p_revision is not null or p_attempt is not null then return unavailable; end if;
   return crm_private.lifecycle_cancel_admitted_core_candidate(grant_row.grant_id,selected,p_session,null,'discover');
 end if;
 if p_job is null or p_session is null then return unavailable; end if;
 if p_action='observe' then
   if p_generation is not null or p_challenge is not null or p_revision is not null or p_attempt is not null then return unavailable; end if;
   result:=crm_private.lifecycle_cancel_admitted_core_candidate(grant_row.grant_id,selected,p_session,p_job,'observe');
   -- A read-only grant must not receive an admission, even a prior one.
   return result-'currentAdmission'-'originalAttempt'-'settlement';
 end if;
 if p_generation is null or p_challenge is null or p_revision is null then return unavailable; end if;
 if p_action='preview' then
   if p_attempt is not null then return unavailable; end if;
   return crm_private.lifecycle_cancel_admitted_core_candidate(grant_row.grant_id,selected,p_session,p_job,'recover',p_generation,p_challenge,p_revision);
 end if;
 if p_attempt is null then return unavailable; end if;
 -- Status is an exact, read-only receipt lookup; ordinary clear is not proof.
 result:=crm_private.lifecycle_cancel_admitted_core_candidate(grant_row.grant_id,selected,p_session,p_job,'observe',p_generation,p_challenge,p_revision,p_attempt);
 if result ? 'settlement' then return result->'settlement'; end if;
 if p_action='status' then return unavailable; end if;
 -- The user-confirmed plugin action must reuse one exact preview and attempt
 -- ID. Prepare and cancel are one DB transaction, not two remote requests.
 -- A lost response can be resolved with status; never blindly re-send.
 prepared:=crm_private.lifecycle_cancel_admitted_core_candidate(grant_row.grant_id,selected,p_session,p_job,'prepare',p_generation,p_challenge,p_revision,p_attempt);
 if prepared->>'outcome' is distinct from 'prepared' then return unavailable; end if;
 result:=crm_private.lifecycle_cancel_admitted_core_candidate(grant_row.grant_id,selected,p_session,p_job,'cancel',p_generation,p_challenge,p_revision,p_attempt);
 if not coalesce(result->>'outcome' in ('cancelled','already_cancelled','stale_revision','too_late_or_uncertain','abandoned'),false) then
   -- Never commit a hidden prepared reservation on malformed/unknown result.
   raise exception 'check-in result unavailable' using errcode='40001';
 end if;
 return result;
end
$plugin$;
revoke all on function public.lifecycle_checkin_plugin_candidate(uuid,uuid,text,bigint,uuid,text,uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.lifecycle_checkin_plugin_candidate(uuid,uuid,text,bigint,uuid,text,uuid) to authenticated;

insert into public.workspaces (id, slug, display_name, workspace_type, is_active)
values ('c1589000-0000-4000-8000-000000000001','cancel-baseline-ws','Cancellation baseline','studio',true);
insert into public.artists (id, workspace_id, slug, display_name, timezone, default_currency, is_active)
values ('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000001',
 'cancel-baseline-artist','Cancellation baseline','Europe/London','GBP',true);
insert into public.clients (id,full_name,email)
values ('c1589000-0000-4000-8000-000000000003','Cancellation baseline','cancel-baseline@example.test');
insert into public.projects (id,client_id,artist_id,title,status)
values ('c1589000-0000-4000-8000-000000000004','c1589000-0000-4000-8000-000000000003',
 'c1589000-0000-4000-8000-000000000002','Cancellation baseline','active');
insert into public.sessions (id,artist_id,client_id,project_id,appointment_type,start_at,end_at,status)
values
 ('c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000002',
  'c1589000-0000-4000-8000-000000000003','c1589000-0000-4000-8000-000000000004',
  'tattoo_session',date_trunc('hour',now())-interval '29 hours',date_trunc('hour',now())-interval '25 hours','completed'),
 ('c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000002',
  'c1589000-0000-4000-8000-000000000003','c1589000-0000-4000-8000-000000000004',
  'tattoo_session',date_trunc('hour',now())+interval '10 days',date_trunc('hour',now())+interval '10 days 4 hours','confirmed');

insert into public.automation_rules (id,artist_id,name,trigger_event_type,action_type,action_title,action_priority,
 schedule_anchor,anchor_offset_minutes,condition_appointment_type,message_purpose,message_channel,message_locale,is_enabled)
values ('c1589000-0000-4000-8000-000000000007','c1589000-0000-4000-8000-000000000002',
 'Cancellation baseline','appointment.scheduled','send_client_message','Cancellation baseline','normal',
 'session_end',1440,'tattoo_session','post_session_checkin','email','en',true);
insert into public.automation_events (id,activity_id,artist_id,event_type,entity_kind,entity_id,occurred_at)
values
 ('c1589000-0000-4000-8000-000000000008','c1589000-0000-4000-8000-000000000018','c1589000-0000-4000-8000-000000000002',
 'appointment.scheduled','session','c1589000-0000-4000-8000-000000000005',now()-interval '5 days'),
 ('c1589000-0000-4000-8000-000000000009','c1589000-0000-4000-8000-000000000019','c1589000-0000-4000-8000-000000000002',
 'appointment.scheduled','session','c1589000-0000-4000-8000-000000000006',now());

insert into public.automation_jobs (id,rule_id,rule_version,event_id,artist_id,action_type,action_title,action_priority,
 scheduled_at,status,attempt_count,schedule_anchor,anchor_offset_minutes,condition_appointment_type,
 message_purpose,message_channel,message_locale,session_id)
select v.id,'c1589000-0000-4000-8000-000000000007',r.version,v.event_id,r.artist_id,
 'send_client_message','Cancellation baseline','normal',s.end_at+interval '24 hours',
 'pending',0,'session_end',1440,'tattoo_session','post_session_checkin','email','en',s.id
from (values
 ('c1589000-0000-4000-8000-000000000010'::uuid,'c1589000-0000-4000-8000-000000000008'::uuid,'c1589000-0000-4000-8000-000000000005'::uuid),
 ('c1589000-0000-4000-8000-000000000011'::uuid,'c1589000-0000-4000-8000-000000000009'::uuid,'c1589000-0000-4000-8000-000000000006'::uuid)
) v(id,event_id,session_id)
join public.sessions s on s.id=v.session_id
join public.automation_rules r on r.id='c1589000-0000-4000-8000-000000000007';


insert into auth.users (id,email) values
 ('c1589000-0000-4000-8000-000000000021','cancel-manager@example.test'),
 ('c1589000-0000-4000-8000-000000000022','cancel-reader@example.test');
insert into public.profiles (id,email,display_name,role,is_active) values
 ('c1589000-0000-4000-8000-000000000021','cancel-manager@example.test','Cancel Manager','booking_manager',true),
 ('c1589000-0000-4000-8000-000000000022','cancel-reader@example.test','Cancel Reader','booking_manager',true);
insert into public.artist_memberships (profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active,grant_source)
values
 ('c1589000-0000-4000-8000-000000000021','c1589000-0000-4000-8000-000000000002','manager',false,false,false,true,true,'explicit'),
 ('c1589000-0000-4000-8000-000000000022','c1589000-0000-4000-8000-000000000002','read_only',false,false,false,false,true,'explicit');

-- Second authorized manager: recovery must not rely on the original actor.
insert into auth.users(id,email) values ('c1589000-0000-4000-8000-000000000023','cancel-manager-secondary@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('c1589000-0000-4000-8000-000000000023','cancel-manager-secondary@example.test','Second Cancel Manager','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active,grant_source)
values ('c1589000-0000-4000-8000-000000000023','c1589000-0000-4000-8000-000000000002','manager',false,false,false,true,true,'explicit');

create function pg_temp.as_cancel_profile(p uuid) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',p,'role','authenticated')::text,true)::void;
$$;
grant execute on function pg_temp.as_cancel_profile(uuid) to authenticated;
select ok(has_function_privilege('authenticated','public.cancel_pending_lifecycle_job_candidate(uuid,uuid,text)','EXECUTE')
 and not has_function_privilege('anon','public.cancel_pending_lifecycle_job_candidate(uuid,uuid,text)','EXECUTE')
 and not has_function_privilege('service_role','public.cancel_pending_lifecycle_job_candidate(uuid,uuid,text)','EXECUTE'),
 'candidate execute grant is authenticated only');

select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000022');
set local role authenticated;
select throws_ok($$select public.cancel_pending_lifecycle_job_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000010',null)$$,
 '42501',null,'read-only member cannot cancel');
reset role;
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002',null,null,'discover_due')#>>'{items,0,sessionId}','c1589000-0000-4000-8000-000000000005','Today includes completed earlier session with due check-in');
select is(jsonb_array_length(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002',null,null,'discover_due')->'items'),1,'Today excludes future job outside next 24h');
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002',null,null,'discover_due')->>'hasMore','false','bounded Today list reports no truncation for one item');
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005',null,'discover_due')->>'outcome','unavailable','Today list rejects caller-selected session');

select throws_ok($$select public.cancel_pending_lifecycle_job_candidate('c1589000-0000-4000-8000-000000000099','c1589000-0000-4000-8000-000000000010',null)$$,
 '42501',null,'unauthorized artist refused before job lookup');
select is(public.cancel_pending_lifecycle_job_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000099',null)->>'outcome',
 'not_available','unknown job has no exposed data');
select throws_ok($$select public.cancel_pending_lifecycle_job_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000010','untrusted arbitrary reason')$$,
 '22023',null,'reason is constrained');
-- The receipt protocol requires a prepared operation before any mutation.
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','cancel', 'invented', gen_random_uuid())->>'outcome','not_available','unreserved operation cannot cancel');
select set_config('test.cancel_revision',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','observe')->>'revision',true);
select set_config('test.cancel_operation',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','prepare',current_setting('test.cancel_revision'))->>'operation_id',true);
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','observe')->>'outcome','unsettled','fresh page read sees unresolved reservation');
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','prepare',current_setting('test.cancel_revision'))->>'operation_id',current_setting('test.cancel_operation'),'duplicate prepare cannot create another operation');
reset role;
update public.automation_jobs set scheduled_at=scheduled_at+interval '5 minutes' where id='c1589000-0000-4000-8000-000000000010';
set local role authenticated;
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','cancel',current_setting('test.cancel_revision'),current_setting('test.cancel_operation')::uuid)->>'outcome','stale_revision','old displayed revision refused inside the locked operation');
select set_config('test.cancel_revision_v2',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','observe')->>'revision',true);
select isnt(current_setting('test.cancel_revision_v2'),current_setting('test.cancel_revision'),'schedule edit changes revision');
select set_config('test.cancel_operation',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','prepare',current_setting('test.cancel_revision_v2'))->>'operation_id',true);
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','reconcile',current_setting('test.cancel_revision_v2'),current_setting('test.cancel_operation')::uuid)->>'outcome','safe_to_confirm_again','reconcile settles and fences unused reservation');
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','cancel',current_setting('test.cancel_revision_v2'),current_setting('test.cancel_operation')::uuid)->>'outcome','abandoned','late original submission cannot mutate after reconciliation');
-- Expiry is a test-only 15-minute candidate, not an operational policy.
select set_config('test.expired_operation',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','prepare',current_setting('test.cancel_revision_v2'))->>'operation_id',true);
reset role;
update crm_private.lifecycle_cancel_operation_candidate set created_at=clock_timestamp()-interval '16 minutes'
where operation_id=current_setting('test.expired_operation')::uuid;
set local role authenticated;
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','cancel',current_setting('test.cancel_revision_v2'),current_setting('test.expired_operation')::uuid)->>'outcome','abandoned','expired operation cannot cancel even without a replacement');
select set_config('test.expired_operation',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','prepare',current_setting('test.cancel_revision_v2'))->>'operation_id',true);
reset role;
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000023');
set local role authenticated;
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','observe')->>'outcome','unsettled','second manager cannot take a live reservation');
select ok((public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','observe')->>'operation_id') is null,'other manager never sees original operation id');
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','reconcile',current_setting('test.cancel_revision_v2'),current_setting('test.expired_operation')::uuid)->>'outcome','not_available','other manager cannot reconcile original operation directly');
reset role;
update public.artist_memberships set is_active=false where profile_id='c1589000-0000-4000-8000-000000000021' and artist_id='c1589000-0000-4000-8000-000000000002';
update crm_private.lifecycle_cancel_operation_candidate set created_at=clock_timestamp()-interval '16 minutes'
where operation_id=current_setting('test.expired_operation')::uuid;
set local role authenticated;
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','observe')->>'can_cancel','true','expired reservation permits a fresh explicit confirmation');
select ok((public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','observe')->>'operation_id') is null,'expired observation does not expose original operation id');
reset role;
select ok((select outcome is null and settled_at is null from crm_private.lifecycle_cancel_operation_candidate where operation_id=current_setting('test.expired_operation')::uuid),
 'ordinary observation does not settle expired reservation');
set local role authenticated;
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','prepare', 'wrong-revision')->>'outcome','stale_or_unavailable','stale replacement request does not settle reservation');
reset role;
select ok((select outcome is null from crm_private.lifecycle_cancel_operation_candidate where operation_id=current_setting('test.expired_operation')::uuid),'stale prepare leaves original reservation unchanged');
set local role authenticated;
select set_config('test.replacement_operation',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','prepare',current_setting('test.cancel_revision_v2'),null,'client_already_updated')->>'operation_id',true);
select isnt(current_setting('test.replacement_operation'),current_setting('test.expired_operation'),'second manager receives new operation identity');
reset role;
select is((select outcome from crm_private.lifecycle_cancel_operation_candidate where operation_id=current_setting('test.expired_operation')::uuid),'abandoned','fresh prepare fences old operation atomically');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select throws_ok($expired$select public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','cancel',current_setting('test.cancel_revision_v2'),current_setting('test.expired_operation')::uuid)$expired$,'42501',null,'revoked manager cannot cancel');
reset role;
update public.artist_memberships set is_active=true where profile_id='c1589000-0000-4000-8000-000000000021' and artist_id='c1589000-0000-4000-8000-000000000002';
set local role authenticated;
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','cancel',current_setting('test.cancel_revision_v2'),current_setting('test.expired_operation')::uuid)->>'outcome','abandoned','late original request after restored access cannot cancel');
reset role;
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000010'),'pending','old request leaves actual job pending');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000023');
set local role authenticated;
select set_config('test.cancel_operation',current_setting('test.replacement_operation'),true);

select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','cancel',current_setting('test.cancel_revision_v2'),current_setting('test.cancel_operation')::uuid)->>'outcome','cancelled','fresh prepared confirmation cancels exactly once');
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','cancel',current_setting('test.cancel_revision_v2'),current_setting('test.cancel_operation')::uuid)->>'outcome','cancelled','same operation returns its original committed receipt');
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','reconcile',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010','observe')->>'revision',current_setting('test.cancel_operation')::uuid)->>'outcome','cancelled','reconciliation reads committed successful receipt');
select is(public.cancel_pending_lifecycle_job_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000010','client_already_updated')->>'outcome',
 'already_cancelled','repeat does not mutate the terminal row');
reset role;
select is((select count(*)::int from public.activity_log where artist_id='c1589000-0000-4000-8000-000000000002'
 and event_type='automation.job_cancelled' and metadata->>'job_id'='c1589000-0000-4000-8000-000000000010'),1,'one bounded audit event');
select results_eq($$select status::text,attempt_count from public.automation_jobs where id='c1589000-0000-4000-8000-000000000010'$$,
 $$values ('cancelled'::text,0)$$,'original job stays cancelled and unattempted');
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'pending','future session unaffected');

-- Bound client attempt recovery: independent of the actual job-10 cancel.
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select set_config('test.bound_revision',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',true);
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'recovery','clear','bound observation reports no committed unresolved attempt initially');
select ok(not has_function_privilege('anon','public.lifecycle_cancel_bound_observation_candidate(uuid,uuid,uuid)','execute'),'anonymous observation denied');

select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','reconcile','c1589000-0000-4000-8000-000000000063',current_setting('test.bound_revision'),current_setting('test.bound_revision'),'c1589000-0000-4000-8000-000000000062')->>'outcome','still_uncertain','missing binding cannot attest safety');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000061',current_setting('test.bound_revision'))->>'outcome','prepared','prepare binds exact client attempt in the reservation transaction');
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'recovery','pending','server observation restores committed attempt on remount');
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'client_attempt_id','c1589000-0000-4000-8000-000000000061','restore client attempt rather than server reservation id');
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'original_revision',current_setting('test.bound_revision'),'restored attempt carries original revision');
select ok((public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'operation_id') is null,'bound observation never exposes server reservation id');
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'can_cancel','false','pending observation cannot authorize fresh confirmation');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000061',current_setting('test.bound_revision'))->>'outcome','still_uncertain','lost prepare reply cannot create a second reservation');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','reconcile','c1589000-0000-4000-8000-000000000061','wrong-revision',current_setting('test.bound_revision'),'c1589000-0000-4000-8000-000000000062')->>'outcome','still_uncertain','wrong original revision cannot reconcile');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','reconcile','c1589000-0000-4000-8000-000000000061',current_setting('test.bound_revision'), 'wrong-current','c1589000-0000-4000-8000-000000000062')->>'outcome','still_uncertain','wrong current revision cannot reconcile');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','reconcile','c1589000-0000-4000-8000-000000000061',current_setting('test.bound_revision'),current_setting('test.bound_revision'),null)->>'outcome','still_uncertain','missing refresh challenge cannot reconcile');
reset role;
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000023');
set local role authenticated;
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','reconcile','c1589000-0000-4000-8000-000000000061',current_setting('test.bound_revision'),current_setting('test.bound_revision'),'c1589000-0000-4000-8000-000000000062')->>'outcome','still_uncertain','second manager cannot recover first manager attempt');
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'recovery','unavailable','other manager cannot observe private attempt identity');
select ok((public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'client_attempt_id') is null,'other manager sees no client attempt id');
reset role;
select is((select count(*)::int from crm_private.lifecycle_cancel_attempt_binding_candidate where client_attempt_id='c1589000-0000-4000-8000-000000000061'),1,'exactly one binding survives replay');
select is((select count(*)::int from crm_private.lifecycle_cancel_operation_candidate where job_id='c1589000-0000-4000-8000-000000000011' and outcome is null),1,'one unresolved reservation before recovery');
-- Expired own binding remains recoverable. An authorized different manager
-- may explicitly prepare a replacement after expiry, but observation alone
-- cannot settle the earlier reservation or reveal its identity.
update crm_private.lifecycle_cancel_operation_candidate o set created_at=clock_timestamp()-interval '16 minutes'
where o.operation_id=(select b.operation_id from crm_private.lifecycle_cancel_attempt_binding_candidate b
 where b.actor_id='c1589000-0000-4000-8000-000000000021' and b.client_attempt_id='c1589000-0000-4000-8000-000000000061');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'recovery','pending','expired own bound reservation restored on remount');
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'client_attempt_id','c1589000-0000-4000-8000-000000000061','expired own binding keeps exact client attempt');
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'can_cancel','false','expired own attempt requires reconciliation before fresh confirmation');
reset role;
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000023');
set local role authenticated;
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'recovery','clear','authorized second manager can explicitly confirm after expiry');
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'can_cancel','true','expiry does not strand the new authorized operator');
select ok((public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'client_attempt_id') is null and (public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'operation_id') is null,'expired foreign observation leaks neither identifier');
reset role;
select ok((select o.outcome is null and o.settled_at is null from crm_private.lifecycle_cancel_operation_candidate o
 join crm_private.lifecycle_cancel_attempt_binding_candidate b on b.operation_id=o.operation_id
 where b.actor_id='c1589000-0000-4000-8000-000000000021' and b.client_attempt_id='c1589000-0000-4000-8000-000000000061'),'expired observation is read-only for both actors');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select set_config('test.bound_receipt',public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','reconcile','c1589000-0000-4000-8000-000000000061',current_setting('test.bound_revision'),current_setting('test.bound_revision'),'c1589000-0000-4000-8000-000000000062')::text,true);
select is(current_setting('test.bound_receipt')::jsonb->>'outcome','safe_to_confirm_again','lost response recovered by original client attempt');
select is(current_setting('test.bound_receipt')::jsonb->>'client_attempt_id','c1589000-0000-4000-8000-000000000061','receipt echoes exact client attempt only after validation');
select is(current_setting('test.bound_receipt')::jsonb->>'refresh_id','c1589000-0000-4000-8000-000000000062','receipt matches fresh challenge');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','cancel','c1589000-0000-4000-8000-000000000061',current_setting('test.bound_revision'))->>'outcome','abandoned','delayed bound cancel cannot mutate after recovery');
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'recovery','clear','settled attempt no longer blocks committed observation');
reset role;
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'pending','reconciliation never cancels a message');
select is((select count(*)::int from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='c1589000-0000-4000-8000-000000000011'),0,'reconciliation writes no cancel audit');
select is((select count(*)::int from public.email_messages where automation_job_id='c1589000-0000-4000-8000-000000000011'),0,'reconciliation creates no email');
select ok(not has_table_privilege('authenticated','crm_private.lifecycle_cancel_attempt_binding_candidate','select'),'binding storage remains private');

-- Bound takeover, not just the underlying unbound operation primitive.
-- Preserve the earlier lost-reply recovery test and the future job.
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000064',current_setting('test.bound_revision'))->>'outcome','prepared','original manager creates a distinct bound reservation');
reset role;
update crm_private.lifecycle_cancel_operation_candidate o set created_at=clock_timestamp()-interval '16 minutes'
where o.operation_id=(select b.operation_id from crm_private.lifecycle_cancel_attempt_binding_candidate b
 where b.actor_id='c1589000-0000-4000-8000-000000000021' and b.client_attempt_id='c1589000-0000-4000-8000-000000000064');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000023');
set local role authenticated;
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000065',current_setting('test.bound_revision'))->>'outcome','prepared','second manager atomically prepares replacement after expiry');
select is(public.lifecycle_cancel_bound_observation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011')->>'client_attempt_id','c1589000-0000-4000-8000-000000000065','new manager restores own replacement attempt');
reset role;
select is((select o.outcome from crm_private.lifecycle_cancel_operation_candidate o
 join crm_private.lifecycle_cancel_attempt_binding_candidate b on b.operation_id=o.operation_id
 where b.actor_id='c1589000-0000-4000-8000-000000000021' and b.client_attempt_id='c1589000-0000-4000-8000-000000000064'),'abandoned','superseded bound operation is terminal');
select is((select count(*)::int from crm_private.lifecycle_cancel_operation_candidate
 where artist_id='c1589000-0000-4000-8000-000000000002' and session_id='c1589000-0000-4000-8000-000000000006' and job_id='c1589000-0000-4000-8000-000000000011' and outcome is null),1,'one unresolved operation under partial unique index');
select is((select o.actor_id::text from crm_private.lifecycle_cancel_operation_candidate o
 where o.artist_id='c1589000-0000-4000-8000-000000000002' and o.session_id='c1589000-0000-4000-8000-000000000006' and o.job_id='c1589000-0000-4000-8000-000000000011' and o.outcome is null),'c1589000-0000-4000-8000-000000000023','replacement is owned by second manager');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','cancel','c1589000-0000-4000-8000-000000000064',current_setting('test.bound_revision'))->>'outcome','abandoned','old bound cancel cannot execute after takeover');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','reconcile','c1589000-0000-4000-8000-000000000064',current_setting('test.bound_revision'),current_setting('test.bound_revision'),'c1589000-0000-4000-8000-000000000066')->>'outcome','still_uncertain','superseded reconcile cannot rearm while replacement is outstanding');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000064',current_setting('test.bound_revision'))->>'outcome','still_uncertain','superseded attempt cannot prepare again');
reset role;
select ok((select o.outcome is null and o.settled_at is null from crm_private.lifecycle_cancel_operation_candidate o
 join crm_private.lifecycle_cancel_attempt_binding_candidate b on b.operation_id=o.operation_id
 where b.actor_id='c1589000-0000-4000-8000-000000000023' and b.client_attempt_id='c1589000-0000-4000-8000-000000000065'),'old requests leave replacement unresolved');
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'pending','takeover alone does not cancel the job');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000023');
set local role authenticated;
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','reconcile','c1589000-0000-4000-8000-000000000065',current_setting('test.bound_revision'),current_setting('test.bound_revision'),'c1589000-0000-4000-8000-000000000067')->>'outcome','safe_to_confirm_again','new owner can independently settle its own replacement');
reset role;
select is((select count(*)::int from crm_private.lifecycle_cancel_operation_candidate where job_id='c1589000-0000-4000-8000-000000000011' and outcome is null),0,'no unresolved reservation after replacement owner reconciles');
select is((select count(*)::int from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='c1589000-0000-4000-8000-000000000011'),0,'takeover and reconcile do not produce cancel audit');
select ok(not exists(select 1 from public.email_messages where automation_job_id='c1589000-0000-4000-8000-000000000011')
 and not exists(select 1 from crm_private.lifecycle_whatsapp_payloads where automation_job_id='c1589000-0000-4000-8000-000000000011')
 and not exists(select 1 from crm_private.lifecycle_instagram_payloads where automation_job_id='c1589000-0000-4000-8000-000000000011'),'bound takeover produces no channel artifacts');

-- Multi-day candidate: the planned last session stays independently
-- cancellable, but a changed member snapshot or a new last day invalidates
-- the earlier explicit confirmation. No real appointments are involved.
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select set_config('test.block_before',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',true);
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'can_cancel','true','standalone future check-in may be cancelled in advance');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000070',current_setting('test.block_before'))->>'outcome','prepared','prepare against initial final-day snapshot');
reset role;
insert into public.sessions(id,artist_id,client_id,project_id,appointment_type,start_at,end_at,status)
select 'c1589000-0000-4000-8000-000000000071',artist_id,client_id,project_id,appointment_type,start_at-interval '1 day',end_at-interval '1 day','confirmed'
from public.sessions where id='c1589000-0000-4000-8000-000000000006';
set local role authenticated;
select set_config('test.block_with_previous',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',true);
select isnt(current_setting('test.block_before'),current_setting('test.block_with_previous'),'adding earlier day changes revision even when target remains final day');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','cancel','c1589000-0000-4000-8000-000000000070',current_setting('test.block_before'))->>'outcome','stale_revision','old confirmation cannot cancel after block membership changes');
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'can_cancel','true','planned last day remains eligible after predecessor is added');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000073',current_setting('test.block_with_previous'))->>'outcome','prepared','new confirmation binds current two-day block');
reset role;
insert into public.sessions(id,artist_id,client_id,project_id,appointment_type,start_at,end_at,status)
select 'c1589000-0000-4000-8000-000000000072',artist_id,client_id,project_id,appointment_type,start_at+interval '1 day',end_at+interval '1 day','confirmed'
from public.sessions where id='c1589000-0000-4000-8000-000000000006';
set local role authenticated;
select set_config('test.block_with_next',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',true);
select isnt(current_setting('test.block_with_previous'),current_setting('test.block_with_next'),'adding later day changes revision and final anchor');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','cancel','c1589000-0000-4000-8000-000000000073',current_setting('test.block_with_previous'))->>'outcome','stale_revision','old final-day confirmation cannot cancel after later day is appended');
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'can_cancel','false','non-final day is not eligible for wellbeing cancellation');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000074',current_setting('test.block_with_next'))->>'outcome','still_uncertain','non-final day cannot prepare through bound adapter');
select is(public.cancel_pending_lifecycle_job_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000011',null)->>'outcome','too_late_or_uncertain','primitive also rejects non-final day');
reset role;
update public.sessions set start_at=start_at+interval '8 days',end_at=end_at+interval '8 days' where id='c1589000-0000-4000-8000-000000000072';
set local role authenticated;
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'can_cancel','true','moving later day out restores target as final anchor for fresh confirmation');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','cancel','c1589000-0000-4000-8000-000000000073',current_setting('test.block_with_previous'))->>'outcome','stale_revision','settled stale attempt remains fenced after block splits');
reset role;
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'pending','block-change checks do not cancel job');
select is((select count(*)::int from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='c1589000-0000-4000-8000-000000000011'),0,'stale block confirmations create no cancellation audit');
select ok(not exists(select 1 from public.email_messages where automation_job_id='c1589000-0000-4000-8000-000000000011')
 and not exists(select 1 from crm_private.lifecycle_whatsapp_payloads where automation_job_id='c1589000-0000-4000-8000-000000000011')
 and not exists(select 1 from crm_private.lifecycle_instagram_payloads where automation_job_id='c1589000-0000-4000-8000-000000000011'),'block-change checks create no outbound artifacts');
-- The visible block returns to A, but two committed schedule mutations
-- must not revive the old confirmation. No-op edits and reads do not bump.
select set_config('test.block_aba_generation',(select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='c1589000-0000-4000-8000-000000000002')::text,true);
select set_config('test.block_aba_members',crm_private.lifecycle_email_members('c1589000-0000-4000-8000-000000000006','post_session_checkin')::text,true);
set local role authenticated;
select set_config('test.block_aba_revision',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',true);
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000075',current_setting('test.block_aba_revision'))->>'outcome','prepared','prepare on split block before unseen ABA');
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',current_setting('test.block_aba_revision'),'repeated observation keeps same revision');
reset role;
select is((select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='c1589000-0000-4000-8000-000000000002'),current_setting('test.block_aba_generation')::bigint,'ordinary observation and prepare do not mutate schedule generation');
update public.sessions set start_at=start_at,end_at=end_at where id='c1589000-0000-4000-8000-000000000072';
select is((select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='c1589000-0000-4000-8000-000000000002'),current_setting('test.block_aba_generation')::bigint,'no-op schedule update does not bump generation');
update public.sessions set start_at=start_at-interval '8 days',end_at=end_at-interval '8 days' where id='c1589000-0000-4000-8000-000000000072';
update public.sessions set start_at=start_at+interval '8 days',end_at=end_at+interval '8 days' where id='c1589000-0000-4000-8000-000000000072';
select is(crm_private.lifecycle_email_members('c1589000-0000-4000-8000-000000000006','post_session_checkin')::text,current_setting('test.block_aba_members'),'original canonical members restored exactly');
select is((select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='c1589000-0000-4000-8000-000000000002'),current_setting('test.block_aba_generation')::bigint+2,'both schedule transitions advance generation');
set local role authenticated;
select isnt(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',current_setting('test.block_aba_revision'),'unseen exact block ABA invalidates previous revision');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','cancel','c1589000-0000-4000-8000-000000000075',current_setting('test.block_aba_revision'))->>'outcome','stale_revision','ABA cannot revive old bound confirmation');
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'can_cancel','true','fresh confirmation remains available after schedule settles');
reset role;
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'pending','ABA test keeps job pending');
select is((select count(*)::int from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='c1589000-0000-4000-8000-000000000011'),0,'ABA test creates no cancel audit');
select set_config('test.timezone_generation',(select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='c1589000-0000-4000-8000-000000000002')::text,true);
update public.artists set timezone='UTC' where id='c1589000-0000-4000-8000-000000000002';
update public.artists set timezone='Europe/London' where id='c1589000-0000-4000-8000-000000000002';
select is((select generation from crm_private.lifecycle_schedule_generation_candidate where artist_id='c1589000-0000-4000-8000-000000000002'),current_setting('test.timezone_generation')::bigint+2,'timezone round trip also advances generation');
select ok(not has_table_privilege('authenticated','crm_private.lifecycle_schedule_generation_candidate','select') and not has_table_privilege('authenticated','crm_private.lifecycle_schedule_generation_candidate','update'),'generation storage remains private');

-- Row-local ABA regression: all pre-existing fields including updated_at
-- must be exactly equal in this one transaction. The old snapshot hash
-- alone would revive the confirmation. No real client records.
select set_config('test.rule_row_before',(select (to_jsonb(r)-'lifecycle_witness_candidate')::text from public.automation_rules r where id='c1589000-0000-4000-8000-000000000007'),true);
select set_config('test.rule_witness_before',(select lifecycle_witness_candidate::text from public.automation_rules where id='c1589000-0000-4000-8000-000000000007'),true);
set local role authenticated;
select set_config('test.rule_aba_revision',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',true);
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000076',current_setting('test.rule_aba_revision'))->>'outcome','prepared','prepare before rule enable ABA');
reset role;
update public.automation_rules set is_enabled=false where id='c1589000-0000-4000-8000-000000000007';
update public.automation_rules set is_enabled=true where id='c1589000-0000-4000-8000-000000000007';
select is((select (to_jsonb(r)-'lifecycle_witness_candidate')::text from public.automation_rules r where id='c1589000-0000-4000-8000-000000000007'),current_setting('test.rule_row_before'),'rule snapshot without witness returns byte-identically');
select ok((select lifecycle_witness_candidate>current_setting('test.rule_witness_before')::bigint from public.automation_rules where id='c1589000-0000-4000-8000-000000000007'),'rule ABA advances witness');
set local role authenticated;
select isnt(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',current_setting('test.rule_aba_revision'),'rule ABA changes revision');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','cancel','c1589000-0000-4000-8000-000000000076',current_setting('test.rule_aba_revision'))->>'outcome','stale_revision','rule ABA cannot revive old confirmation');
reset role;
select set_config('test.job_row_before',(select (to_jsonb(j)-'lifecycle_witness_candidate')::text from public.automation_jobs j where id='c1589000-0000-4000-8000-000000000011'),true);
select set_config('test.job_witness_before',(select lifecycle_witness_candidate::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),true);
set local role authenticated;
select set_config('test.job_aba_revision',public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',true);
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','prepare','c1589000-0000-4000-8000-000000000077',current_setting('test.job_aba_revision'))->>'outcome','prepared','prepare before job timing ABA');
reset role;
update public.automation_jobs set scheduled_at=scheduled_at+interval '5 minutes' where id='c1589000-0000-4000-8000-000000000011';
update public.automation_jobs set scheduled_at=scheduled_at-interval '5 minutes' where id='c1589000-0000-4000-8000-000000000011';
select is((select (to_jsonb(j)-'lifecycle_witness_candidate')::text from public.automation_jobs j where id='c1589000-0000-4000-8000-000000000011'),current_setting('test.job_row_before'),'job snapshot without witness returns byte-identically');
select ok((select lifecycle_witness_candidate>current_setting('test.job_witness_before')::bigint from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'job ABA advances witness');
set local role authenticated;
select isnt(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'revision',current_setting('test.job_aba_revision'),'job ABA changes revision');
select is(public.lifecycle_cancel_bound_attempt_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','cancel','c1589000-0000-4000-8000-000000000077',current_setting('test.job_aba_revision'))->>'outcome','stale_revision','job ABA cannot revive old confirmation');
select is(public.lifecycle_cancel_operation_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000011','observe')->>'can_cancel','true','fresh confirmation remains available after rule/job ABA');
reset role;
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'pending','ABA refusals preserve job');
select is((select count(*)::int from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='c1589000-0000-4000-8000-000000000011'),0,'ABA refusals create no cancellation audit');
select ok(not has_sequence_privilege('authenticated','crm_private.lifecycle_job_rule_witness_candidate','usage'),'witness sequence is private');

-- Clean up only these synthetic schedule members before the independent
-- competing-rule tests. Retain earlier test operations and the target job.
update public.sessions set status='cancelled',cancelled_at=now() where id in ('c1589000-0000-4000-8000-000000000071','c1589000-0000-4000-8000-000000000072');

-- Actual authenticated admission RPC candidate, same synthetic job and lock.
-- Test helper is invoker-only and exists only within this rolled-back test.
create function pg_temp.admitted(p_action text,p_gen bigint default null,p_challenge uuid default null,p_rev text default null,p_attempt uuid default null,
 p_current_gen bigint default null,p_current_challenge uuid default null,p_current_rev text default null,p_refresh uuid default null)
returns jsonb language sql as $test$
 select public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006',
 'c1589000-0000-4000-8000-000000000011',p_action,p_gen,p_challenge,p_rev,p_attempt,p_current_gen,p_current_challenge,p_current_rev,p_refresh)
$test$;
grant execute on function pg_temp.admitted(text,bigint,uuid,text,uuid,bigint,uuid,text,uuid) to authenticated;
select ok(not has_function_privilege('anon','public.lifecycle_cancel_admitted_candidate(uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)','execute')
 and not has_function_privilege('service_role','public.lifecycle_cancel_admitted_candidate(uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)','execute')
 and not has_table_privilege('authenticated','crm_private.lifecycle_cancel_admission_candidate','select'),'admission storage private, RPC authenticated only');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000022');
set local role authenticated;
select throws_ok($$select pg_temp.admitted('observe')$$,'42501',null,'read-only actor cannot observe admission');
select throws_ok($$select public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002',null,null,'discover_due')$$,'42501',null,'read-only actor cannot list due check-ins');
select throws_ok($$select public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006',null,'discover')$$,'42501',null,'read-only actor cannot discover check-in');
reset role;
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select set_config('test.admit_rev',pg_temp.admitted('observe')->>'currentRevision',true);
select is(pg_temp.admitted('observe')->>'currentGeneration','0','initial generation is zero and observation creates no admission');
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006',null,'discover')->>'jobId','c1589000-0000-4000-8000-000000000011','exact discovery finds only requested session job');
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006',null,'discover')->>'channel','unresolved','discovery never assumes delivery channel');
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006',null,'discover')->>'state','scheduled','unattempted pending job has scheduled display state');
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000071',null,'discover')->>'outcome','none','authorized job-free session returns none');
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000099',null,'discover')->>'outcome','unavailable','missing session never treated as none');
select is(pg_temp.admitted('discover')->>'outcome','unavailable','discovery rejects a caller-selected job');
select is(pg_temp.admitted('observe')->>'currentGeneration','0','discovery does not issue an admission');
-- A human capability is not an OAuth grant. Even the same authenticated
-- actor may not call this browser endpoint with an OAuth claim.
select set_config('request.jwt.claims',jsonb_build_object('sub','c1589000-0000-4000-8000-000000000021','role','authenticated','client_id','synthetic-oauth-checkin')::text,true);
select throws_ok($$select pg_temp.admitted('observe')$$,'42501',null,'OAuth token cannot bypass browser-only admission');
select throws_ok($$select pg_temp.admitted('recover',0,'c1589000-0000-4000-8000-000000000081',current_setting('test.admit_rev'))$$,'42501',null,'OAuth token cannot issue a browser admission');
select throws_ok($$select public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002',null,null,'discover_due')$$,'42501',null,'OAuth token cannot read browser due lane');
select throws_ok($$select pg_temp.admitted('cancel',1,'c1589000-0000-4000-8000-000000000081',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000091')$$,'42501',null,'OAuth token cannot cancel by direct RPC');
select set_config('request.jwt.claims',jsonb_build_object('sub','c1589000-0000-4000-8000-000000000021','role','authenticated','client_id',null)::text,true);
select throws_ok($$select pg_temp.admitted('observe')$$,'42501',null,'malformed OAuth claim fails closed');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
select is(pg_temp.admitted('observe')->>'currentGeneration','0','denied OAuth calls produce no admission');

select is(jsonb_array_length(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002',null,null,'discover_due')->'items'),0,'Today does not relist cancelled earlier check-in');
select is(pg_temp.admitted('observe')->>'scheduledAt',public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006',null,'discover')->>'scheduledAt','locked observation independently returns exact display time');
select set_config('test.admit_one',pg_temp.admitted('recover',0,'c1589000-0000-4000-8000-000000000081',current_setting('test.admit_rev'))::text,true);
select is(current_setting('test.admit_one')::jsonb->>'outcome','admitted','first explicit recovery issues admission');
select is(current_setting('test.admit_one')::jsonb->>'actorId','c1589000-0000-4000-8000-000000000021','receipt actor derived from authenticated identity');
select is(pg_temp.admitted('recover',0,'c1589000-0000-4000-8000-000000000082',current_setting('test.admit_rev'))->>'outcome','unavailable','delayed recovery cannot supersede newer admission');
select set_config('test.admit_two',pg_temp.admitted('recover',1,'c1589000-0000-4000-8000-000000000082',current_setting('test.admit_rev'))::text,true);
select is(current_setting('test.admit_two')::jsonb->>'generation','2','second recovery advances exact actor occurrence generation');
select is(pg_temp.admitted('observe')->'currentAdmission',current_setting('test.admit_two')::jsonb-'outcome'-'challenge'-'serverNow','independent observation corroborates exact current admission');

select is(pg_temp.admitted('recover',2,'c1589000-0000-4000-8000-000000000081',current_setting('test.admit_rev'))->>'outcome','unavailable','replayed recovery challenge refused');
select is(pg_temp.admitted('prepare',1,'c1589000-0000-4000-8000-000000000081',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000091')->>'outcome','unavailable','retired admission cannot prepare');
select is(pg_temp.admitted('reconcile',1,'c1589000-0000-4000-8000-000000000081',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000091',1,'c1589000-0000-4000-8000-000000000081',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000096')->>'outcome','unavailable','retirement requires exact current admission');
select set_config('test.admit_retired',pg_temp.admitted('reconcile',1,'c1589000-0000-4000-8000-000000000081',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000091',2,'c1589000-0000-4000-8000-000000000082',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000096')::text,true);
select is(current_setting('test.admit_retired')::jsonb->>'outcome','retired_admission','exact unbound retirement receipt');
select is(current_setting('test.admit_retired')::jsonb#>>'{retiredAttempt,validUntil}',current_setting('test.admit_one')::jsonb->>'validUntil','retirement preserves historical expiry');
select is(current_setting('test.admit_retired')::jsonb#>>'{currentAdmission,generation}','2','retirement receipt contains current admission');
select is(pg_temp.admitted('reconcile',1,'c1589000-0000-4000-8000-000000000081',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000091',2,'c1589000-0000-4000-8000-000000000082',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000096'),current_setting('test.admit_retired')::jsonb,'unbound correlation is read-only and repeatable');
reset role;
update crm_private.lifecycle_cancel_admission_candidate set valid_until=0 where actor_id='c1589000-0000-4000-8000-000000000021' and generation=2;
set local role authenticated;
select is(pg_temp.admitted('prepare',2,'c1589000-0000-4000-8000-000000000082',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000092')->>'outcome','unavailable','server clock refuses expired admission');
select ok(not (pg_temp.admitted('observe') ? 'currentAdmission'),'expired admission omitted from authenticated current observation');
select set_config('test.admit_three',pg_temp.admitted('recover',2,'c1589000-0000-4000-8000-000000000083',current_setting('test.admit_rev'))::text,true);
select is(pg_temp.admitted('prepare',3,'c1589000-0000-4000-8000-000000000083',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000093')->>'outcome','prepared','current admission binds an exact attempt');
select is(pg_temp.admitted('prepare',3,'c1589000-0000-4000-8000-000000000083',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000094')->>'outcome','unavailable','consumed admission cannot prepare twice');
reset role;
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000023');
set local role authenticated;
select is(pg_temp.admitted('recover',0,'c1589000-0000-4000-8000-000000000084',current_setting('test.admit_rev')),jsonb_build_object('outcome','unavailable'),'foreign active reservation leaks no identity');
select is(pg_temp.admitted('cancel',3,'c1589000-0000-4000-8000-000000000083',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000093')->>'outcome','unavailable','other manager cannot use original admission');
reset role;
update public.automation_jobs set scheduled_at=scheduled_at+interval '5 minutes' where id='c1589000-0000-4000-8000-000000000011';
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select set_config('test.admit_current',pg_temp.admitted('observe')->>'currentRevision',true);
select set_config('test.admit_restore',pg_temp.admitted('recover',3,'c1589000-0000-4000-8000-000000000085',current_setting('test.admit_current'))::text,true);
select is(current_setting('test.admit_restore')::jsonb->>'outcome','pending','existing own binding restores without a new admission');
select is(current_setting('test.admit_restore')::jsonb#>>'{originalAttempt,revision}',current_setting('test.admit_rev'),'restoration preserves original revision');
select is(current_setting('test.admit_restore')::jsonb->>'currentRevision',current_setting('test.admit_current'),'restoration distinguishes current revision');
select is(pg_temp.admitted('observe')->'originalAttempt',current_setting('test.admit_restore')::jsonb->'originalAttempt','independent observation corroborates original attempt');
select is(pg_temp.admitted('observe')->>'actorId','c1589000-0000-4000-8000-000000000021','observation scope includes exact authenticated actor');
select ok(not (pg_temp.admitted('observe',3,'c1589000-0000-4000-8000-000000000083',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000093') ? 'settlement'),'pending attempt has no terminal settlement');
select is(pg_temp.admitted('cancel',3,'c1589000-0000-4000-8000-000000000083',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000093')->>'outcome','stale_revision','stale bound attempt cannot cancel');
select is(pg_temp.admitted('reconcile',3,'c1589000-0000-4000-8000-000000000083',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000093',null,null,current_setting('test.admit_current'),'c1589000-0000-4000-8000-000000000097')->>'outcome','safe_to_confirm_again','bound reconciliation settles without new admission');
select is(pg_temp.admitted('observe',3,'c1589000-0000-4000-8000-000000000083',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000093')#>>'{settlement,outcome}','safe_to_confirm_again','separate exact readback confirms settled bound attempt');
select ok(not (pg_temp.admitted('observe',3,'c1589000-0000-4000-8000-000000000083',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000094') ? 'settlement'),'guessed attempt has no settlement');
select ok(not (pg_temp.admitted('observe') ? 'settlement'),'ordinary clear observation is not settlement evidence');
reset role;
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000023');
set local role authenticated;
select ok(not (pg_temp.admitted('observe',3,'c1589000-0000-4000-8000-000000000083',current_setting('test.admit_rev'),'c1589000-0000-4000-8000-000000000093') ? 'settlement'),'other actor sees no settled identity');

reset role;
select is((select count(*)::int from crm_private.lifecycle_cancel_admission_candidate),3,'observe, restoration and reconciliation do not advance generation');
select is((select count(*)::int from crm_private.lifecycle_cancel_admission_candidate where client_attempt_id is not null),1,'exactly one admission consumed');
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'pending','admission refusals and recovery leave job pending');
select is((select count(*)::int from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='c1589000-0000-4000-8000-000000000011'),0,'admission recovery produces no cancellation audit');

-- An attempted job cannot be claimed cancelled by this initial API.
update public.automation_jobs set attempt_count=1 where id='c1589000-0000-4000-8000-000000000011';
set local role authenticated;
select is(public.cancel_pending_lifecycle_job_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000011',null)->>'outcome',
 'too_late_or_uncertain','attempted pending job fails closed');
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006',null,'discover')->>'state','unknown','attempted pending job is not presented as scheduled');
reset role;
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'pending','refusal preserves job state');

-- Two revisions of the same occurrence are not safe to cancel by a
-- single row identifier. No queued artifacts are needed to prove ambiguity.
update public.automation_jobs set attempt_count=0 where id='c1589000-0000-4000-8000-000000000011';
insert into public.automation_jobs (id,rule_id,rule_version,event_id,artist_id,
 action_type,action_title,action_priority,scheduled_at,status,attempt_count,schedule_anchor,
 anchor_offset_minutes,condition_appointment_type,message_purpose,message_channel,message_locale,session_id,lifecycle_revision)
select 'c1589000-0000-4000-8000-000000000041',rule_id,rule_version,event_id,artist_id,
 action_type,action_title,action_priority,scheduled_at,'pending',0,schedule_anchor,
 anchor_offset_minutes,condition_appointment_type,message_purpose,message_channel,message_locale,session_id,2
from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011';
set local role authenticated;
select is(public.cancel_pending_lifecycle_job_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000011',null)->>'outcome',
 'too_late_or_uncertain','original revision with a competing revision fails closed');
select is(public.cancel_pending_lifecycle_job_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000041',null)->>'outcome',
 'too_late_or_uncertain','replacement revision also fails closed');
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000006',null,'discover')->>'outcome','unavailable','multiple job revisions refuse discovery');
reset role;
select is((select count(*)::int from public.automation_jobs where session_id='c1589000-0000-4000-8000-000000000006' and message_purpose='post_session_checkin' and status='pending'),2,
 'refused ambiguous cancellation preserves both revisions');
select is((select count(*)::int from public.activity_log where artist_id='c1589000-0000-4000-8000-000000000002'
 and event_type='automation.job_cancelled'),1,'refusals add no false success audit event');

-- A new rule ID can materialise the same event again. Exercise the real
-- scheduler rather than merely inserting a second revision by hand.
insert into public.automation_rules (id,artist_id,name,trigger_event_type,action_type,action_title,action_priority,
 schedule_anchor,anchor_offset_minutes,condition_appointment_type,message_purpose,message_channel,message_locale,is_enabled)
values ('c1589000-0000-4000-8000-000000000051','c1589000-0000-4000-8000-000000000002',
 'Replacement check-in rule','appointment.scheduled','send_client_message','Replacement check-in rule','normal',
 'session_end',1440,'tattoo_session','post_session_checkin','email','en',true);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select lives_ok($tick$select * from public.service_run_automation_tick(500)$tick$,'scheduler materialises a replacement rule after cancellation');
select lives_ok($tick$select * from public.service_run_automation_tick(500)$tick$,'repeated scheduler pass does not revive the cancelled occurrence');
reset role;
select is((select count(*)::int from crm_private.lifecycle_manual_cancel_candidate
 where artist_id='c1589000-0000-4000-8000-000000000002' and session_id='c1589000-0000-4000-8000-000000000005'),1,
 'one durable logical cancellation remains');
select is((select count(*)::int from public.automation_jobs
 where rule_id='c1589000-0000-4000-8000-000000000051' and session_id='c1589000-0000-4000-8000-000000000005'
 and status='cancelled' and attempt_count=0),1,'replacement rule produces a fenced terminal row');
select is((select count(*)::int from public.automation_jobs
 where session_id='c1589000-0000-4000-8000-000000000005' and message_purpose='post_session_checkin' and status<>'cancelled'),0,
 'all materialised check-in revisions for the cancelled occurrence stay terminal');
select is((select count(*)::int from public.email_messages m join public.automation_jobs j on j.id=m.automation_job_id
 where j.session_id='c1589000-0000-4000-8000-000000000005'),0,'cancelled occurrence has no email artifacts');
select is((select count(*)::int from crm_private.lifecycle_whatsapp_payloads m join public.automation_jobs j on j.id=m.automation_job_id
 where j.session_id='c1589000-0000-4000-8000-000000000005'),0,'cancelled occurrence has no WhatsApp artifacts');
select is((select count(*)::int from crm_private.lifecycle_instagram_payloads m join public.automation_jobs j on j.id=m.automation_job_id
 where j.session_id='c1589000-0000-4000-8000-000000000005'),0,'cancelled occurrence has no Instagram artifacts');
select is((select count(*)::int from public.automation_jobs
 where rule_id='c1589000-0000-4000-8000-000000000051' and session_id='c1589000-0000-4000-8000-000000000006' and status='pending'),1,
 'replacement rule still schedules a future session');
-- Requeue protection: an attempted pending transition cannot revive a fenced row.
update public.automation_jobs set status='pending',cancelled_at=null
where rule_id='c1589000-0000-4000-8000-000000000051' and session_id='c1589000-0000-4000-8000-000000000005';
select is((select status::text from public.automation_jobs where rule_id='c1589000-0000-4000-8000-000000000051'
 and session_id='c1589000-0000-4000-8000-000000000005'),'cancelled','pending transition is fenced too');
select ok(not has_table_privilege('authenticated','crm_private.lifecycle_manual_cancel_candidate','select')
 and not has_table_privilege('authenticated','crm_private.lifecycle_manual_cancel_candidate','insert')
 and not has_table_privilege('anon','crm_private.lifecycle_manual_cancel_candidate','select'),'decision storage is private');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
set local role authenticated;
select is(public.cancel_pending_lifecycle_job_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000010','client_already_updated')->>'outcome',
 'already_cancelled','repeat original request remains idempotent after rule recreation');
reset role;
-- Isolated synthetic plugin occurrence. No real OAuth registration is
-- modified and no broad automation ceiling is enabled.
insert into public.sessions (id,artist_id,client_id,project_id,appointment_type,start_at,end_at,status)
select 'c1589000-0000-4000-8000-000000000201',artist_id,client_id,project_id,appointment_type,
 date_trunc('hour',now())+interval '30 days',date_trunc('hour',now())+interval '30 days 4 hours','confirmed'
from public.sessions where id='c1589000-0000-4000-8000-000000000006';
insert into public.automation_events(id,activity_id,artist_id,event_type,entity_kind,entity_id,occurred_at)
values ('c1589000-0000-4000-8000-000000000202','c1589000-0000-4000-8000-000000000203',
 'c1589000-0000-4000-8000-000000000002','appointment.scheduled','session','c1589000-0000-4000-8000-000000000201',now());
insert into public.automation_jobs(id,rule_id,rule_version,event_id,artist_id,action_type,action_title,action_priority,
 scheduled_at,status,attempt_count,schedule_anchor,anchor_offset_minutes,condition_appointment_type,message_purpose,message_channel,message_locale,session_id)
select 'c1589000-0000-4000-8000-000000000204',r.id,r.version,'c1589000-0000-4000-8000-000000000202',r.artist_id,
 'send_client_message','Synthetic plugin checkin','normal',s.end_at+interval '24 hours','pending',0,'session_end',1440,
 'tattoo_session','post_session_checkin','email','en',s.id
from public.sessions s join public.automation_rules r on r.id='c1589000-0000-4000-8000-000000000007'
where s.id='c1589000-0000-4000-8000-000000000201';

insert into crm_private.gpt_action_clients(id,artist_id,binding_mode,integration_key,display_name,oauth_client_id,can_read_appointments,is_active)
values
 ('c1589000-0000-4000-8000-000000000211',null,'profile','checkin-synthetic-a','Synthetic Checkin A','oauth-checkin-synthetic-a',false,true),
 ('c1589000-0000-4000-8000-000000000212',null,'profile','checkin-synthetic-b','Synthetic Checkin B','oauth-checkin-synthetic-b',false,true);
insert into crm_private.gpt_profile_artist_contexts(gpt_client_id,profile_id,artist_id)
select g.id,'c1589000-0000-4000-8000-000000000021','c1589000-0000-4000-8000-000000000002'
from crm_private.gpt_action_clients g where g.integration_key in ('checkin-synthetic-a','checkin-synthetic-b');
create function pg_temp.plugin_checkin(p_action text,p_generation bigint default null,p_challenge uuid default null,p_revision text default null,p_attempt uuid default null)
returns jsonb language sql as $t$
 select public.lifecycle_checkin_plugin_candidate('c1589000-0000-4000-8000-000000000201',
 case when p_action='discover' then null else 'c1589000-0000-4000-8000-000000000204'::uuid end,
 p_action,p_generation,p_challenge,p_revision,p_attempt)
$t$;
grant execute on function pg_temp.plugin_checkin(text,bigint,uuid,text,uuid) to authenticated;
select ok(not has_function_privilege('authenticated','crm_private.lifecycle_cancel_admitted_core_candidate(uuid,uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)','execute')
 and not has_table_privilege('authenticated','crm_private.lifecycle_checkin_plugin_grant_candidate','insert')
 and not has_table_privilege('authenticated','crm_private.lifecycle_checkin_plugin_grant_candidate','update'),'plugin principal and grant are private');

select set_config('request.jwt.claims',jsonb_build_object('sub','c1589000-0000-4000-8000-000000000021','role','authenticated','client_id','oauth-checkin-synthetic-a')::text,true);
set local role authenticated;
select throws_ok($$select pg_temp.plugin_checkin('discover')$$,'42501',null,'registered client has no default checkin grant');
reset role;
insert into crm_private.lifecycle_checkin_plugin_grant_candidate(gpt_client_id,profile_id,artist_id,can_read,can_cancel)
values
 ('c1589000-0000-4000-8000-000000000211','c1589000-0000-4000-8000-000000000021','c1589000-0000-4000-8000-000000000002',true,false),
 ('c1589000-0000-4000-8000-000000000212','c1589000-0000-4000-8000-000000000021','c1589000-0000-4000-8000-000000000002',true,true);
set local role authenticated;
select is(pg_temp.plugin_checkin('discover')->>'jobId','c1589000-0000-4000-8000-000000000204','scoped read finds exact session job without broad automation ceiling');
select set_config('test.plugin_rev',pg_temp.plugin_checkin('observe')->>'currentRevision',true);
select ok(not (pg_temp.plugin_checkin('observe') ? 'currentAdmission'),'plugin observe does not expose confirmation admission');
select throws_ok($$select pg_temp.plugin_checkin('preview',0,'c1589000-0000-4000-8000-000000000221',current_setting('test.plugin_rev'))$$,'42501',null,'read-only plugin grant cannot issue preview');
select throws_ok($$select pg_temp.plugin_checkin('confirm',1,'c1589000-0000-4000-8000-000000000221',current_setting('test.plugin_rev'),'c1589000-0000-4000-8000-000000000231')$$,'42501',null,'read-only plugin grant cannot confirm cancellation');
select is(public.lifecycle_checkin_plugin_candidate('c1589000-0000-4000-8000-000000000099',null,'discover')->>'outcome','unavailable','unknown session does not leak metadata');
reset role;
update crm_private.lifecycle_checkin_plugin_grant_candidate set can_cancel=true where gpt_client_id='c1589000-0000-4000-8000-000000000211';
set local role authenticated;
select is(pg_temp.plugin_checkin('preview',0,'c1589000-0000-4000-8000-000000000221',current_setting('test.plugin_rev'))->>'outcome','admitted','narrow write grant issues one scoped preview');
select pg_temp.as_cancel_profile('c1589000-0000-4000-8000-000000000021');
select is(public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000201','c1589000-0000-4000-8000-000000000204','prepare',1,'c1589000-0000-4000-8000-000000000221',current_setting('test.plugin_rev'),'c1589000-0000-4000-8000-000000000231')->>'outcome','unavailable','browser cannot consume plugin preview even for same actor');
select ok(not (public.lifecycle_cancel_admitted_candidate('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000201','c1589000-0000-4000-8000-000000000204','observe') ? 'currentAdmission'),'browser cannot read plugin preview');
select set_config('request.jwt.claims',jsonb_build_object('sub','c1589000-0000-4000-8000-000000000021','role','authenticated','client_id','oauth-checkin-synthetic-b')::text,true);
select is(pg_temp.plugin_checkin('confirm',1,'c1589000-0000-4000-8000-000000000221',current_setting('test.plugin_rev'),'c1589000-0000-4000-8000-000000000231')->>'outcome','unavailable','second registered plugin cannot use first preview');
reset role;
update crm_private.lifecycle_checkin_plugin_grant_candidate set can_cancel=false where gpt_client_id='c1589000-0000-4000-8000-000000000211';
select set_config('request.jwt.claims',jsonb_build_object('sub','c1589000-0000-4000-8000-000000000021','role','authenticated','client_id','oauth-checkin-synthetic-a')::text,true);
set local role authenticated;
select throws_ok($$select pg_temp.plugin_checkin('confirm',1,'c1589000-0000-4000-8000-000000000221',current_setting('test.plugin_rev'),'c1589000-0000-4000-8000-000000000231')$$,'42501',null,'revocation closes confirmation');
reset role;
update crm_private.lifecycle_checkin_plugin_grant_candidate set can_cancel=true where gpt_client_id='c1589000-0000-4000-8000-000000000211';
set local role authenticated;
select is(pg_temp.plugin_checkin('confirm',1,'c1589000-0000-4000-8000-000000000221',current_setting('test.plugin_rev'),'c1589000-0000-4000-8000-000000000231')->>'outcome','unavailable','restored capability cannot revive old grant preview');
select is(pg_temp.plugin_checkin('preview',1,'c1589000-0000-4000-8000-000000000222',current_setting('test.plugin_rev'))->>'outcome','admitted','fresh preview after grant rotation');
select is(pg_temp.plugin_checkin('confirm',2,'c1589000-0000-4000-8000-000000000222',current_setting('test.plugin_rev'),'c1589000-0000-4000-8000-000000000232')->>'outcome','cancelled','atomic plugin confirm cancels exact occurrence');
select is(pg_temp.plugin_checkin('status',2,'c1589000-0000-4000-8000-000000000222',current_setting('test.plugin_rev'),'c1589000-0000-4000-8000-000000000232')->>'outcome','cancelled','exact plugin status resolves lost response');
select is(pg_temp.plugin_checkin('confirm',2,'c1589000-0000-4000-8000-000000000222',current_setting('test.plugin_rev'),'c1589000-0000-4000-8000-000000000232')->>'outcome','cancelled','identical plugin repeat reads terminal receipt');
select is(pg_temp.plugin_checkin('status',2,'c1589000-0000-4000-8000-000000000222',current_setting('test.plugin_rev'),'c1589000-0000-4000-8000-000000000233')->>'outcome','unavailable','guessed attempt cannot read settlement');
select set_config('request.jwt.claims',jsonb_build_object('sub','c1589000-0000-4000-8000-000000000021','role','authenticated','client_id','oauth-checkin-synthetic-b')::text,true);
select is(pg_temp.plugin_checkin('status',2,'c1589000-0000-4000-8000-000000000222',current_setting('test.plugin_rev'),'c1589000-0000-4000-8000-000000000232')->>'outcome','unavailable','second plugin cannot read first terminal receipt');
reset role;
select is((select count(*)::int from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='c1589000-0000-4000-8000-000000000204'),1,'plugin cancellation produces exactly one audit');
select is((select count(*)::int from crm_private.lifecycle_cancel_operation_candidate where job_id='c1589000-0000-4000-8000-000000000204' and outcome is null),0,'atomic plugin operation leaves no hidden pending reservation');
select is((select count(*)::int from crm_private.gpt_action_clients where integration_key in ('checkin-synthetic-a','checkin-synthetic-b') and can_manage_automations),0,'broad automation ceiling remains off');
select ok(not exists(select 1 from public.email_messages where automation_job_id='c1589000-0000-4000-8000-000000000204')
 and not exists(select 1 from crm_private.lifecycle_whatsapp_payloads where automation_job_id='c1589000-0000-4000-8000-000000000204')
 and not exists(select 1 from crm_private.lifecycle_instagram_payloads where automation_job_id='c1589000-0000-4000-8000-000000000204'),'plugin cancellation creates no delivery artifact');

select ok(not exists (
 select 1 from crm_private.lifecycle_cancel_operation_candidate
 where settled_at < created_at
), 'same-transaction settlement never predates the cancellation reservation');

select * from finish();
rollback;
