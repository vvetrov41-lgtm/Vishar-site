-- #1639: a finite pilot the owner accepts without a proven account usage
-- reading. It wraps the existing reservation, so provenance, admissions, lease
-- and the append-only ledger stay as they are, and adds absolute caps: 3
-- reservations a UTC day, 21 ever, 7 days from first enable, one source. At 380
-- Neurons each, 21 reservations are 7,980 Neurons, under US$0.09 at the list
-- price. That bounds this shadow, not the account's bill. Installed disabled.

create table crm_private.clef_reply_shadow_residual_admission (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  artist_id uuid,
  integration_key text,
  channel text,
  expires_at timestamptz,
  -- Set by the first enable and kept: disabling does not restart the 7 days.
  first_enabled_at timestamptz,
  check (not enabled or (artist_id is not null and integration_key is not null
    and channel is not null and expires_at is not null and first_enabled_at is not null))
);
alter table crm_private.clef_reply_shadow_residual_admission enable row level security;
revoke all on crm_private.clef_reply_shadow_residual_admission from public, anon, authenticated, service_role;
insert into crm_private.clef_reply_shadow_residual_admission default values;

create function crm_private.stamp_clef_reply_shadow_residual_admission()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.first_enabled_at := coalesce(old.first_enabled_at, case when new.enabled then clock_timestamp() end);
  if new.enabled and new.expires_at > new.first_enabled_at + interval '7 days' then
    raise exception 'the pilot ends 7 days after it was first enabled' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function crm_private.stamp_clef_reply_shadow_residual_admission() from public, anon, authenticated, service_role;
create trigger stamp_clef_reply_shadow_residual_admission
  before update on crm_private.clef_reply_shadow_residual_admission
  for each row execute function crm_private.stamp_clef_reply_shadow_residual_admission();
-- Removing the row would forget when the pilot began.
create trigger keep_clef_reply_shadow_residual_admission
  before delete or truncate on crm_private.clef_reply_shadow_residual_admission
  for each statement execute function crm_private.keep_clef_reply_shadow_budget();

create function public.service_reserve_clef_reply_shadow_residual(p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_pilot crm_private.clef_reply_shadow_residual_admission;
  v_claim jsonb;
  v_left integer;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    return jsonb_build_object('status', 'off');
  end if;
  -- The reservation's own serialization lock, taken first so the caps below are
  -- counted and spent as one step. A disable waits on the shared row lock.
  perform pg_advisory_xact_lock(hashtextextended('crm-clef-reply-shadow-budget', 0));
  select * into v_pilot from crm_private.clef_reply_shadow_residual_admission for share;
  if not found or not v_pilot.enabled or v_pilot.expires_at <= clock_timestamp() then
    return jsonb_build_object('status', 'off');
  end if;
  -- Every reservation ever counts, whichever path or budget name made it.
  if (select count(*) >= 21 or count(*) filter (where l.reserved_at >=
        date_trunc('day', clock_timestamp() at time zone 'utc') at time zone 'utc') >= 3
      from crm_private.clef_reply_shadow_budget_ledger l) then
    return jsonb_build_object('status', 'budget');
  end if;

  -- A block, so that refusing after the reservation also undoes its spend.
  begin
    v_claim := public.service_reserve_clef_reply_shadow(p_job_id, p_lease_token);
    if v_claim ->> 'status' <> 'reserved' then
      return v_claim;
    end if;
    v_left := floor(extract(epoch from (v_pilot.expires_at - clock_timestamp())) * 1000);
    if v_left <= 0 or not exists (
      select 1 from crm_private.clef_reply_shadow_evidence e
      where e.message_id = (v_claim ->> 'message_id')::uuid and e.artist_id = v_pilot.artist_id
        and e.integration_key = v_pilot.integration_key and e.channel = v_pilot.channel
    ) then
      raise exception using errcode = 'CL001';
    end if;
  exception when sqlstate 'CL001' then
    return jsonb_build_object('status', 'out_of_scope');
  end;
  return jsonb_set(v_claim, '{dispatch_within_ms}', to_jsonb(least((v_claim ->> 'dispatch_within_ms')::integer, v_left)));
end;
$$;
revoke all on function public.service_reserve_clef_reply_shadow_residual(uuid, uuid) from public, anon, authenticated;
grant execute on function public.service_reserve_clef_reply_shadow_residual(uuid, uuid) to service_role;
