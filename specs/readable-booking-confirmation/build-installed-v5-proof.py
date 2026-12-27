"""Emit a rollback-only local integration proof, not a deployable migration.

Run ONLY against an isolated database built from the canonical migrations.
The tested approval gate uses temporary synthetic opt-ins; it is not the
future private, generation-bound production authority.
"""
from pathlib import Path
import subprocess
import sys
import json
import uuid

root=Path(__file__).resolve().parents[2]
spec=Path(__file__).parent
n=int(sys.argv[1]) if len(sys.argv)>1 else 3
assert n in (3,12)
fixture=(root/'supabase/tests/3383_grouped_receipt_whatsapp.sql').read_text()
assert fixture.startswith('-- Synthetic-only') and fixture.rstrip().endswith('rollback;')
def once(s,a,b):
    assert s.count(a)==1,(a,s.count(a))
    return s.replace(a,b,1)

# Preserve the old kind constraint exactly, adding only the specific
# synthetic v5 names within the disposable rollback transaction.
kind_sql="""
DO $$
DECLARE original_check text;
BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT original_check
 FROM pg_constraint WHERE conrelid='crm_private.whatsapp_template_proposals'::regclass
 AND conname='whatsapp_template_proposals_kind_check';
 ALTER TABLE crm_private.whatsapp_template_proposals DROP CONSTRAINT whatsapp_template_proposals_kind_check;
 EXECUTE format('ALTER TABLE crm_private.whatsapp_template_proposals ADD CONSTRAINT whatsapp_template_proposals_kind_check CHECK ((%s) OR (artist_id=%L::uuid AND kind ~ %L AND template_name=replace(kind,%L,%L) AND template_language=%L))',
 original_check,'a1111111-1111-4111-8111-111111111111',
 '^booking_tattoo_cash_(single|pair|group_([3-9]|1[0-2]))_v5$','booking_tattoo','booking_card_tattoo','en_GB');
END $$;
"""
patch=(spec/'parameter-candidate.sql').read_text()+(spec/'approval-candidate.sql').read_text()
patch+=subprocess.check_output([sys.executable,str(spec/'build-integration-candidate.py')],cwd=root,text=True)
patch+=kind_sql+(spec/'arity-constraint-candidate.sql').read_text()
patch+=subprocess.check_output([sys.executable,str(spec/'build-intent-candidate.py')],cwd=root,text=True)
fixture=once(fixture,'select no_plan();',
 'create extension if not exists pgtap with schema extensions;\nset local search_path=public,extensions,pg_catalog;\nselect no_plan();\n'+patch)
template='booking_card_tattoo_cash_group_'+str(n)+'_v5'
kind=template.replace('booking_card_tattoo','booking_tattoo')
artist='a1111111-1111-4111-8111-111111111111'
fixture=once(fixture,"select set_config('request.jwt.claims',\n '{\"sub\":\"c7111111-1111-4111-8111-111111111111\",\"role\":\"authenticated\"}',true);",f"""
insert into crm_private.whatsapp_template_proposals(artist_id,kind,template_name,template_language,approval_status,provider_template_id,verified_at,last_failure_code)
values ('{artist}','{kind}','{template}','en_GB','APPROVED','10003',now(),null);
insert into pg_temp.readable_booking_opt_ins values ('{artist}','{template}','vladimir-production','10003',true);
select set_config('request.jwt.claims',
 '{{"sub":"c7111111-1111-4111-8111-111111111111","role":"authenticated"}}',true);""")
if n==12:
    start=fixture.index('insert into public.sessions(')
    end=fixture.index(';',start)+1
    ids=[str(uuid.uuid5(uuid.NAMESPACE_URL,'synthetic-v5-session-'+str(i))) for i in range(n)]
    rows=[]
    for i,sid in enumerate(ids):
        rows.append(f"('{sid}','c7121111-1111-4111-8111-111111111111','c7131111-1111-4111-8111-111111111111','{artist}','tattoo_session','confirmed',date_trunc('day',now())+interval '{80+i} days 11 hours',date_trunc('day',now())+interval '{80+i} days 18 hours',7,980,'GBP')")
    fixture=fixture[:start]+"""insert into public.sessions(id,client_id,project_id,artist_id,appointment_type,status,start_at,end_at,duration_hours,price,currency) values\n"""+',\n'.join(rows)+';'+fixture[end:]
    start=fixture.index("'[{\"session_id\":")
    end=fixture.index(",'studio_direct'",start)
    allocations=json.dumps([dict(session_id=sid,amount=250) for sid in ids],separators=(',',':'))
    fixture=fixture[:start]+f"'{allocations}'::jsonb,3000"+fixture[end:]
start=fixture.index('select ok((select jsonb_array_length(p.body_parameters)=6')
end=fixture.index('select * from finish();',start)
extra=f"""
select is((select count(*)::int from grouped_channel_cards),{n},'canonical booking snapshots');
select ok((select p.template_name='{template}' AND jsonb_array_length(p.body_parameters)={n+4}
from crm_private.booking_card_whatsapp_payloads p join grouped_channel_cards b on b.id=p.booking_card_id),
'exact v5 template and parameter count');
select ok((select p.body_parameters=expected->'body_parameters' and m.body=expected->>'rendered_text'
from crm_private.booking_card_whatsapp_payloads p join grouped_channel_cards b on b.id=p.booking_card_id
join public.communication_messages m on m.id=p.communication_message_id
cross join lateral(select pg_temp.readable_booking_parameters(b.id,'Synthetic') expected) v),
'actual queued payload and stored copy equal canonical v5');
"""
if n==3:
    extra+="""
select ok((select p.body_parameters->>4='£2,450' and p.body_parameters->>5='£300'
and p.body_parameters->>6='£2,150' and p.body_parameters->>1 like '%£880 due)%'
and p.body_parameters->>2 like '%£790 due)%' and p.body_parameters->>3 like '%£480 due)%'
from crm_private.booking_card_whatsapp_payloads p join grouped_channel_cards b on b.id=p.booking_card_id),
'exact unequal per-date amounts');
"""
else:
    extra+="""
select ok((select p.body_parameters->>13='£11,760' and p.body_parameters->>14='£3,000'
and p.body_parameters->>15='£8,760 (£730 per session)'
from crm_private.booking_card_whatsapp_payloads p join grouped_channel_cards b on b.id=p.booking_card_id),
'exact 12-session totals and equal dues');
"""
extra+="""
create temp view proof_outbox as select o.id,p.booking_card_id,p.communication_message_id
from public.integration_outbox o join crm_private.booking_card_whatsapp_payloads p on p.communication_message_id=o.communication_message_id
join grouped_channel_cards b on b.id=p.booking_card_id where o.kind='whatsapp_message';
select is((select count(*)::int from proof_outbox),1,'real trigger enqueues one job');
update public.integration_outbox set next_attempt_at=now()-interval '1 second' where id=(select id from proof_outbox);
select is((select count(*)::int from public.claim_whatsapp_outbox_by_id((select id from proof_outbox),'v5-proof-worker',120) where job_valid),1,'real queue claim valid');
select is((select delivery_allowed from public.service_resolve_whatsapp_booking_card_payload((select id from proof_outbox),'v5-proof-worker')),true,'v5 resolves actual leased card');
select is((select count(*)::int from public.service_resolve_whatsapp_booking_card_payload((select id from proof_outbox),'wrong-worker')),0,'foreign lease cannot read');
select is((select crm_private.create_booking_card_whatsapp(booking_card_id,repeat('c',64),repeat('d',64)) from proof_outbox),(select communication_message_id from proof_outbox),'real creator replay same message');
update pg_temp.readable_booking_opt_ins set enabled=false;
select is((select delivery_allowed from public.service_resolve_whatsapp_booking_card_payload((select id from proof_outbox),'v5-proof-worker')),false,'revocation denies already leased v5');
select is((select count(*)::int from proof_outbox),1,'no alternate message after revocation');
select is(public.service_begin_communication_send((select id from proof_outbox),'v5-proof-worker')->>'reason',
'readable_booking_ineligible','intent rechecks revoked approval and refuses');
select ok((select o.provider_send_started_at is null from public.integration_outbox o join proof_outbox p on p.id=o.id),
'no durable intent written on revocation');
update pg_temp.readable_booking_opt_ins set enabled=true;
update crm_private.whatsapp_template_proposals set verified_at=clock_timestamp()-interval '24 hours'
where template_name like 'booking_card_tattoo_cash_group_%_v5';
select is(public.service_begin_communication_send((select id from proof_outbox),'v5-proof-worker')->>'reason',
'readable_booking_ineligible','wall-clock expired approval denied at intent');
select ok((select o.provider_send_started_at is null from public.integration_outbox o join proof_outbox p on p.id=o.id),
'no durable intent written on expiry');
update crm_private.whatsapp_template_proposals set verified_at=now()
where template_name like 'booking_card_tattoo_cash_group_%_v5';
create temp table intent_receipt as select public.service_begin_communication_send((select id from proof_outbox),'v5-proof-worker') result;
select ok((select result->>'proceed'='true' and (result->>'readable_approval_deadline')::timestamptz=now()+interval '24 hours' from intent_receipt),
'fresh exact approval admits one deadline-bound intent');
select ok((select o.provider_send_started_at is not null from public.integration_outbox o join proof_outbox p on p.id=o.id),
'durable intent actually recorded');
select is(public.service_begin_communication_send((select id from proof_outbox),'v5-proof-worker')->>'reason',
'send_result_unknown','repeat intent remains conservative');

"""
fixture=fixture[:start]+extra+fixture[end:]
print(fixture,end='')
