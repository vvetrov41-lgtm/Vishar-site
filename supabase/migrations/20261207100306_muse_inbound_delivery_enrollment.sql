-- Private delivery ledger and initial gap-fenced Gmail enrollment.
-- No grants, account enrollment, classification dispatch or activation.

-- Source: specs/muse-inbound-postgres/classification-delivery.sql
-- Synthetic-only installed-schema candidate; no public RPC or runtime grants.
-- The source is a durable canonical Gmail reference, not an adapter assertion.
-- Meta references remain unverified and cannot use this delivery ledger.
create table muse_inbound.classification_delivery (
 event_id uuid primary key,
 artist_id uuid not null,
 account_id uuid not null,
 message_id text not null,
 adapter_key text,
 payload_digest text,
 result_digest text,
 decision jsonb,
 acknowledged_at timestamptz,
 unique(account_id,message_id),
 foreign key(account_id,message_id) references muse_inbound.messages(account_id,message_id),
 check((adapter_key is null)=(payload_digest is null)),
 check((result_digest is null)=(decision is null)),
 check(result_digest is null or adapter_key is not null),
 check(acknowledged_at is null or result_digest is not null)
);
alter table muse_inbound.classification_delivery enable row level security;
revoke all on muse_inbound.classification_delivery from public,anon,authenticated,service_role;

create function muse_inbound.register_delivery(p_artist uuid,p_account uuid,p_message text,p_event uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog
as $$
declare found_event uuid;
begin
 if p_event is null or not exists(select 1 from muse_inbound.accounts a join muse_inbound.messages m on m.account_id=a.id
 where a.id=p_account and a.artist_id=p_artist and a.channel='gmail' and m.message_id=p_message) then
 raise exception using errcode='42501',message='source_scope_denied'; end if;
 insert into muse_inbound.classification_delivery(event_id,artist_id,account_id,message_id)
 values(p_event,p_artist,p_account,p_message) on conflict(account_id,message_id) do nothing;
 select event_id into found_event from muse_inbound.classification_delivery where account_id=p_account and message_id=p_message and artist_id=p_artist;
 return found_event;
end;
$$;

create function muse_inbound.record_delivery_admission(p_artist uuid,p_event uuid,p_key text,p_payload text)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
declare d muse_inbound.classification_delivery%rowtype;
begin
 if p_key is null or p_key !~ '^cls:[A-Za-z0-9-]{1,150}:rev1:[0-9a-f]{64}$' or p_payload is null or p_payload !~ '^[0-9a-f]{64}$' then raise exception 'invalid_admission'; end if;
 select * into d from muse_inbound.classification_delivery where artist_id=p_artist and event_id=p_event for update;
 if not found then raise exception using errcode='42501',message='delivery_scope_denied'; end if;
 if d.adapter_key is not null then
 if d.adapter_key=p_key and d.payload_digest=p_payload then return 'existing'; end if;
 raise exception 'admission_conflict'; end if;
 update muse_inbound.classification_delivery set adapter_key=p_key,payload_digest=p_payload where event_id=p_event;
 return 'stored';
end;
$$;

create function muse_inbound.persist_delivery_result(p_artist uuid,p_event uuid,p_key text,p_payload text,p_result text,p_decision jsonb)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
declare d muse_inbound.classification_delivery%rowtype;
begin
 if p_result is null or p_result !~ '^[0-9a-f]{64}$' or p_decision is null or jsonb_typeof(p_decision)<>'object'
 or p_decision->'visible' is distinct from 'true'::jsonb then raise exception 'invalid_decision'; end if;
 if p_decision->>'state'='pending_review' then
 if not(p_decision?'reason') or (p_decision-'state'-'reason'-'visible')<>'{}'::jsonb or
 not coalesce(p_decision->>'reason' in ('unavailable','stale_or_unverified','invalid_result','uncertain','inconsistent_result','model_timeout','invalid_output','muse_unavailable','context_stale','hash_mismatch','claim_unknown'),false)
 then raise exception 'invalid_decision'; end if;
 elsif p_decision->>'state'='shadow_suggestion' then
 if not(p_decision?'category' and p_decision?'confidence' and p_decision?'reason_code') or
 (p_decision-'state'-'category'-'confidence'-'reason_code'-'visible')<>'{}'::jsonb or jsonb_typeof(p_decision->'confidence')<>'number'
 then raise exception 'invalid_decision'; end if;
 if (p_decision->>'confidence')::numeric not between 0.90 and 1 or not coalesce((
 (p_decision->>'category'='new_enquiry' and p_decision->>'reason_code'='tattoo_request') or
 (p_decision->>'category'='potential_client' and p_decision->>'reason_code' in ('tattoo_request','price_interest')) or
 (p_decision->>'category'='existing_client' and p_decision->>'reason_code'='client_context') or
 (p_decision->>'category'='business_operations' and p_decision->>'reason_code'='business_context') or
 (p_decision->>'category'='personal' and p_decision->>'reason_code'='personal_context') or
 (p_decision->>'category'='marketing_spam' and p_decision->>'reason_code'='promotion')),false) then raise exception 'invalid_decision'; end if;
 else raise exception 'invalid_decision'; end if;
 select * into d from muse_inbound.classification_delivery where artist_id=p_artist and event_id=p_event for update;
 if not found or d.adapter_key is null or d.adapter_key is distinct from p_key or d.payload_digest is distinct from p_payload
 then raise exception using errcode='42501',message='delivery_scope_denied'; end if;
 if d.result_digest is not null then
 if d.result_digest=p_result and d.decision=p_decision then return 'existing'; end if;
 raise exception 'result_conflict'; end if;
 update muse_inbound.classification_delivery set result_digest=p_result,decision=p_decision where event_id=p_event;
 return 'stored';
end;
$$;

create function muse_inbound.confirm_delivery_receipt(p_artist uuid,p_event uuid,p_result text)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
begin
 update muse_inbound.classification_delivery set acknowledged_at=coalesce(acknowledged_at,clock_timestamp())
 where artist_id=p_artist and event_id=p_event and result_digest=p_result and result_digest is not null;
 if not found then raise exception using errcode='42501',message='receipt_scope_denied'; end if;
 return 'confirmed';
end;
$$;
revoke all on function muse_inbound.register_delivery(uuid,uuid,text,uuid),
 muse_inbound.record_delivery_admission(uuid,uuid,text,text),
 muse_inbound.persist_delivery_result(uuid,uuid,text,text,text,jsonb),
 muse_inbound.confirm_delivery_receipt(uuid,uuid,text) from public,anon,authenticated,service_role;

-- Source: specs/muse-inbound-postgres/gmail-enrollment.sql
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
