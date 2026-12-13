\set ON_ERROR_STOP on
begin;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label)
values('f1573100-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','email','google','google_gmail_enrollment_synthetic','{}',true,'enroll@example.test'),
('f1573100-0000-4000-8000-000000000002','a2222222-2222-4222-8222-222222222222','email','google','google_gmail_enrollment_other','{}',true,'enroll@example.test');
do $$
declare a uuid:='a1111111-1111-4111-8111-111111111111'; z uuid:='a2222222-2222-4222-8222-222222222222';
 acc uuid:='f1573100-0000-4000-8000-000000000003'; binding uuid:='f1573100-0000-4000-8000-000000000004'; gen uuid:='f1573100-0000-4000-8000-000000000005'; r jsonb; blocked boolean;
begin
 r:=muse_inbound.enroll_gmail_initial(a,'google_gmail_enrollment_synthetic','enroll@example.test','synthetic-subject','90071992547409931',acc,binding,gen);
 if r->>'state'<>'enrolled_pending_recovery' then raise exception 'initial enrollment failed'; end if;
 r:=muse_inbound.enroll_gmail_initial(a,'google_gmail_enrollment_synthetic','enroll@example.test','synthetic-subject','90071992547409999',gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
 if r->>'state'<>'existing_pending_recovery' or r->>'binding'<>binding::text then raise exception 'replay changed identity'; end if;
 if not exists(select 1 from muse_inbound.bindings b join muse_inbound.recovery_inventory i on i.binding_id=b.id where b.id=binding and b.gap and b.cursor='90071992547409931' and i.anchor=b.cursor and i.phase='inventory') then raise exception 'frozen anchor missing'; end if;
 r:=muse_inbound.claim_gmail_page(a,acc);
 if r->>'state'<>'reconciliation_required' then raise exception 'normal capture enabled'; end if;
 blocked:=false;
 begin perform muse_inbound.enroll_gmail_initial(a,'google_gmail_enrollment_synthetic','enroll@example.test','changed-subject','90071992547409999',gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
 exception when raise_exception then if sqlerrm<>'provider_account_changed' then raise; end if; blocked:=true; end;
 if not blocked then raise exception 'changed subject accepted'; end if;
 blocked:=false;
 begin perform muse_inbound.enroll_gmail_initial(z,'google_gmail_enrollment_other','enroll@example.test','synthetic-subject','90071992547409931',gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
 exception when raise_exception then if sqlerrm<>'enrollment_requires_review' then raise; end if; blocked:=true; end;
 if not blocked then raise exception 'cross artist subject accepted'; end if;
 update public.artist_integrations set is_enabled=false where id='f1573100-0000-4000-8000-000000000001';
 blocked:=false;
 begin perform muse_inbound.enroll_gmail_initial(a,'google_gmail_enrollment_synthetic','enroll@example.test','synthetic-subject','90071992547409931',acc,binding,gen);
 exception when insufficient_privilege then blocked:=true; end;
 if not blocked then raise exception 'disabled integration accepted'; end if;
 if (select count(*) from muse_inbound.gmail_enrollment)<>1 or (select count(*) from muse_inbound.accounts)<>1 then raise exception 'duplicate enrollment'; end if;
 raise notice 'Initial Gmail enrollment gap fenced and artist isolated';
end;
$$;
rollback;
