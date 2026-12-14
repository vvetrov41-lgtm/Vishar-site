-- Local authorization candidate; not a deployed migration.
-- Enrollment is explicit, never inferred from a mailbox name or initialized
-- at the latest history ID. The registry must be populated by a separate
-- verified account enrollment/reconciliation workflow before activation.
create table muse_inbound_candidate.gmail_routes (
  binding_id uuid primary key references muse_inbound_candidate.bindings(id),
  integration_id uuid not null references public.artist_integrations(id),
  mailbox_email text not null check (mailbox_email=lower(btrim(mailbox_email)) and length(mailbox_email) between 3 and 254)
);
alter table muse_inbound_candidate.gmail_routes enable row level security;
revoke all on muse_inbound_candidate.gmail_routes from public,anon,authenticated,service_role;

-- Internal function, no direct execute grants. Lock the integration before
-- the canonical account, consistently with claim/commit/gap. Enrollment and
-- rotation must use this same order.
create function muse_inbound_candidate.verified_gmail_route(p_binding uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog
as $$
declare v_account uuid;
begin
  select a.id into v_account
    from muse_inbound_candidate.gmail_routes r
    join muse_inbound_candidate.bindings b on b.id=r.binding_id
    join muse_inbound_candidate.accounts a on a.id=b.account_id
    join public.artist_integrations i on i.id=r.integration_id and i.artist_id=a.artist_id
    join crm_private.artist_state s on s.artist_id=a.artist_id and s.is_active
    where r.binding_id=p_binding and b.active and a.channel='gmail'
      and i.integration_type='email'::public.artist_integration_type
      and i.provider='google' and i.is_enabled
      and lower(btrim(i.external_account_label))=r.mailbox_email
    for update of i;
  if not found then raise exception using errcode='42501',message='gmail_route_unverified'; end if;
  return v_account;
end;
$$;
revoke all on function muse_inbound_candidate.verified_gmail_route(uuid) from public,anon,authenticated,service_role;

-- The only privileged functions reside in the unexposed candidate schema.
-- Public wrappers below are invokers. The service role has no table grants.
create function muse_inbound_candidate.claim_route(p_artist uuid,p_integration_key text,p_mailbox_email text)
returns jsonb language plpgsql security definer set search_path=pg_catalog
as $$
declare v_integration uuid; v_binding uuid; v_account uuid; answer jsonb;
begin
  if not coalesce(crm_private.is_service_backend(),false) then
    raise exception using errcode='42501',message='backend_only';
  end if;
  select i.id into v_integration from public.artist_integrations i
    join crm_private.artist_state s on s.artist_id=i.artist_id and s.is_active
    where i.artist_id=p_artist and i.integration_key=p_integration_key
      and i.integration_type='email'::public.artist_integration_type
      and i.provider='google' and i.is_enabled
      and lower(btrim(i.external_account_label))=p_mailbox_email
    for update of i;
  if not found then raise exception using errcode='42501',message='gmail_route_unverified'; end if;
  select r.binding_id into v_binding from muse_inbound_candidate.gmail_routes r
    join muse_inbound_candidate.bindings b on b.id=r.binding_id and b.active
    join muse_inbound_candidate.accounts a on a.id=b.account_id and a.artist_id=p_artist and a.channel='gmail'
    where r.integration_id=v_integration and r.mailbox_email=p_mailbox_email;
  if not found then return jsonb_build_object('state','reconciliation_required'); end if;
  -- Fail closed if a misconfigured integration has more than one active route.
  if (select count(*) from muse_inbound_candidate.gmail_routes r
        join muse_inbound_candidate.bindings b on b.id=r.binding_id and b.active
        where r.integration_id=v_integration) <> 1 then
    raise exception using errcode='42501',message='gmail_route_ambiguous';
  end if;
  v_account:=muse_inbound_candidate.verified_gmail_route(v_binding);
  answer:=muse_inbound_candidate.claim_gmail_page(p_artist,v_account);
  if answer->>'state'='claimed' then
    if answer->>'binding_id'<>v_binding::text then raise exception using errcode='42501',message='gmail_route_changed'; end if;
    answer:=answer||jsonb_build_object('artist_id',p_artist,'integration_key',p_integration_key,'mailbox_email',p_mailbox_email);
  end if;
  return answer;
end;
$$;

create function muse_inbound_candidate.finish_route(p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text,p_next_cursor text,p_next_page text,p_refs jsonb)
returns text language plpgsql security definer set search_path=pg_catalog
as $$
begin
  if not coalesce(crm_private.is_service_backend(),false) then raise exception using errcode='42501',message='backend_only'; end if;
  perform muse_inbound_candidate.verified_gmail_route(p_binding);
  return muse_inbound_candidate.finish_gmail_page(p_binding,p_revision,p_epoch,p_cursor,p_page,p_next_cursor,p_next_page,p_refs);
end;
$$;
create function muse_inbound_candidate.gap_route(p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text)
returns text language plpgsql security definer set search_path=pg_catalog
as $$
begin
  if not coalesce(crm_private.is_service_backend(),false) then raise exception using errcode='42501',message='backend_only'; end if;
  perform muse_inbound_candidate.verified_gmail_route(p_binding);
  return muse_inbound_candidate.record_gmail_gap(p_binding,p_revision,p_epoch,p_cursor,p_page);
end;
$$;

revoke all on function muse_inbound_candidate.claim_route(uuid,text,text),
  muse_inbound_candidate.finish_route(uuid,bigint,bigint,text,text,text,text,jsonb),
  muse_inbound_candidate.gap_route(uuid,bigint,bigint,text,text)
  from public,anon,authenticated,service_role;
grant usage on schema muse_inbound_candidate to service_role;
grant execute on function muse_inbound_candidate.claim_route(uuid,text,text),
  muse_inbound_candidate.finish_route(uuid,bigint,bigint,text,text,text,text,jsonb),
  muse_inbound_candidate.gap_route(uuid,bigint,bigint,text,text) to service_role;

create function public.service_claim_muse_gmail_page(p_artist uuid,p_integration_key text,p_mailbox_email text)
returns jsonb language sql security invoker set search_path=pg_catalog
as $$ select muse_inbound_candidate.claim_route(p_artist,p_integration_key,p_mailbox_email) $$;
create function public.service_finish_muse_gmail_page(p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text,p_next_cursor text,p_next_page text,p_refs jsonb)
returns text language sql security invoker set search_path=pg_catalog
as $$ select muse_inbound_candidate.finish_route(p_binding,p_revision,p_epoch,p_cursor,p_page,p_next_cursor,p_next_page,p_refs) $$;
create function public.service_record_muse_gmail_gap(p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text)
returns text language sql security invoker set search_path=pg_catalog
as $$ select muse_inbound_candidate.gap_route(p_binding,p_revision,p_epoch,p_cursor,p_page) $$;
revoke all on function public.service_claim_muse_gmail_page(uuid,text,text),
  public.service_finish_muse_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb),
  public.service_record_muse_gmail_gap(uuid,bigint,bigint,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.service_claim_muse_gmail_page(uuid,text,text),
  public.service_finish_muse_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb),
  public.service_record_muse_gmail_gap(uuid,bigint,bigint,text,text)
  to service_role;
