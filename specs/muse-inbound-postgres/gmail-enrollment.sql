-- Initial enrollment only. Trusted caller must prove the Google subject and
-- anchor with the same scoped token. No public API or reconnect activation.
create table muse_inbound.gmail_enrollment (
 integration_id uuid primary key references public.artist_integrations(id),
 account_id uuid not null unique references muse_inbound.accounts(id),
 binding_id uuid not null unique references muse_inbound.bindings(id),
 provider_subject_digest text not null unique check(provider_subject_digest ~ '^[0-9a-f]{64}$'),
 generation uuid not null unique references muse_inbound.recovery_inventory(generation),
 created_at timestamptz not null default clock_timestamp()
);
alter table muse_inbound.gmail_enrollment enable row level security;
revoke all on muse_inbound.gmail_enrollment from public,anon,authenticated,service_role;
create function muse_inbound.enroll_gmail_initial(p_artist uuid,p_key text,p_mailbox text,p_subject text,p_anchor text,p_account uuid,p_binding uuid,p_generation uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog
as $$
declare i uuid; d text; old muse_inbound.gmail_enrollment%rowtype; b muse_inbound.bindings%rowtype;
begin
 if p_artist is null or p_key is null or p_key !~ '^google_gmail_[a-z0-9_-]{2,60}$'
 or p_mailbox is null or p_mailbox<>lower(btrim(p_mailbox)) or length(p_mailbox) not between 3 and 254
 or p_subject is null or p_subject !~ '^[!-~]{1,255}$'
 or p_anchor is null or p_anchor !~ '^[1-9][0-9]{0,39}$'
 or p_account is null or p_binding is null or p_generation is null
 then raise exception 'invalid_enrollment'; end if;
 select ai.id into i from public.artist_integrations ai join crm_private.artist_state s on s.artist_id=ai.artist_id and s.is_active
 where ai.artist_id=p_artist and ai.integration_key=p_key and ai.integration_type='email'::public.artist_integration_type
 and ai.provider='google' and ai.is_enabled and lower(btrim(ai.external_account_label))=p_mailbox for update of ai;
 if not found then raise exception using errcode='42501',message='gmail_route_unverified'; end if;
 d:=encode(sha256(convert_to('google:'||p_subject,'UTF8')),'hex');
 select * into old from muse_inbound.gmail_enrollment where integration_id=i for update;
 if found then
   if old.provider_subject_digest<>d then raise exception 'provider_account_changed'; end if;
   select * into b from muse_inbound.bindings where id=old.binding_id;
   if not found or not b.active or not b.gap then raise exception 'enrollment_requires_review'; end if;
   if not exists(select 1 from muse_inbound.gmail_routes gr where gr.integration_id=i and gr.binding_id=b.id and gr.mailbox_email=p_mailbox) then raise exception 'enrollment_requires_review'; end if;
   return jsonb_build_object('state','existing_pending_recovery','binding',old.binding_id,'generation',old.generation);
 end if;
 if exists(select 1 from muse_inbound.gmail_enrollment where provider_subject_digest=d)
 or exists(select 1 from muse_inbound.gmail_routes where integration_id=i)
 or exists(select 1 from muse_inbound.accounts where channel='gmail' and provider_account_key=d)
 then raise exception 'enrollment_requires_review'; end if;
 insert into muse_inbound.accounts(id,artist_id,channel,provider_account_key) values(p_account,p_artist,'gmail',d);
 insert into muse_inbound.bindings(id,account_id,active,cursor,page,revision,lease_epoch,lease_until,gap)
 values(p_binding,p_account,true,p_anchor,'',0,1,'-infinity',true);
 insert into muse_inbound.gmail_routes(binding_id,integration_id,mailbox_email) values(p_binding,i,p_mailbox);
 perform muse_inbound.start_recovery_inventory(p_binding,p_generation,p_anchor);
 insert into muse_inbound.gmail_enrollment(integration_id,account_id,binding_id,provider_subject_digest,generation)
 values(i,p_account,p_binding,d,p_generation);
 return jsonb_build_object('state','enrolled_pending_recovery','binding',p_binding,'generation',p_generation);
end;
$$;
revoke all on function muse_inbound.enroll_gmail_initial(uuid,text,text,text,text,uuid,uuid,uuid) from public,anon,authenticated,service_role;
