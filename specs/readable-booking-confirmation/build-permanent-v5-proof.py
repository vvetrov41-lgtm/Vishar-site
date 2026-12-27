"""Generate local-only persistent authority integration; no hosted usage.
Output commits synthetic fixture in disposable DB for separate connections.
The shared production migration/manifest and public resolver signature remain
gated; this is an exact-schema integration candidate, not a release.
"""
from pathlib import Path
import subprocess
import os
import sys
root=Path(__file__).resolve().parents[2]
spec=Path(__file__).parent
n=int(sys.argv[1]) if len(sys.argv)>1 else 3
assert n in (3,12)
assert os.environ.get("VISHAR_DISPOSABLE_REVISION_PROOF")=="yes", "disposable local proof only"
s=subprocess.check_output([sys.executable,str(spec/'build-installed-v5-proof.py'),str(n)],cwd=root,text=True)
def once(a,b):
 global s
 assert s.count(a)==1,(a,s.count(a))
 s=s.replace(a,b,1)
# Replace the temporary approval gate with the private persistent snapshot.
start=s.index('CREATE TEMP TABLE readable_booking_opt_ins(')
end=s.index('-- The existing lease, booking validity',start)
s=s[:start]+(spec/'authority-snapshot-candidate.sql').read_text()+"""
CREATE FUNCTION crm_private.readable_booking_approved(p_artist_id uuid,p_name text,p_language text,p_integration_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,crm_private AS $$
 SELECT crm_private.readable_booking_authority_snapshot(p_artist_id,p_name,p_language,p_integration_key) IS NOT NULL
$$;
"""+s[end:]
s=s.replace('pg_temp.readable_booking_', 'crm_private.readable_booking_')
# Return extra evidence via a candidate wrapper, retaining the existing
# public resolver's return type and ACL until coordinated integration.
# The wrapper checks the original leased resolver, joins only its exact
# conversation, and returns the evidence from the same statement snapshot.
marker='DO $readable_patch$'
assert s.count(marker)==1
wrapper="""
CREATE FUNCTION crm_private.readable_booking_resolver_candidate(p_outbox_id uuid,p_worker_id text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,crm_private AS $$
 SELECT to_jsonb(q)||jsonb_build_object('readable_approval',e,'readable_opt_in',e)
 FROM public.service_resolve_whatsapp_booking_card_payload(p_outbox_id,p_worker_id) q
 JOIN public.communication_messages m ON m.id=q.communication_message_id
 JOIN public.communication_conversations c ON c.id=m.conversation_id
 CROSS JOIN LATERAL (select crm_private.readable_booking_authority_snapshot(q.artist_id,q.template_name,q.template_language,c.integration_key) e) a
 WHERE q.delivery_allowed AND e IS NOT NULL
$$;
REVOKE ALL ON FUNCTION crm_private.readable_booking_resolver_candidate(uuid,text) FROM public,anon,authenticated,service_role;
"""
once(marker,wrapper+marker)
once(' v_readable_deadline timestamptz;$replacement$);',' v_readable_deadline timestamptz;\n v_readable_authority jsonb;$replacement$);')
a=s.index('     perform 1 from crm_private.readable_booking_opt_ins')
b=s.index('     select q.delivery_allowed into v_readable_ok',a)
s=s[:a]+"""     select c0.* into c from public.communication_conversations c0
       join public.communication_messages m0 on m0.conversation_id=c0.id
       where m0.id=v_job.communication_message_id;
     v_readable_authority:=crm_private.readable_booking_lock_authority(
       v_job.artist_id,v_readable_name,'en_GB',c.integration_key);
     v_readable_deadline:=(v_readable_authority->>'verifiedAt')::timestamptz+interval '24 hours';
"""+s[b:]
once("'readable_approval_deadline',v_readable_deadline);","'readable_approval_deadline',v_readable_deadline,'readable_authority',v_readable_authority);")
# Remove old synthetic proposal/opt-in rows and seed the new persistent
# authority in the isolated fixture only. Real enablement is not implemented.
a=s.index('insert into crm_private.whatsapp_template_proposals(artist_id,kind,template_name,template_language,approval_status,provider_template_id,verified_at,last_failure_code)')
b=s.index("select set_config('request.jwt.claims',",a)
template='booking_card_tattoo_cash_group_'+str(n)+'_v5'
s=s[:a]+f"""
insert into crm_private.readable_booking_route_authority
 (artist_id,integration_key,waba_id,phone_number_id,credential_generation,enabled)
values('a1111111-1111-4111-8111-111111111111','vladimir-production','10001','10002','11111111-1111-4111-8111-111111111111',true);
insert into crm_private.readable_booking_template_authority
 (artist_id,template_name,integration_key,waba_id,phone_number_id,credential_generation,authority_epoch,enabled,
 pinned_provider_template_id,observed_provider_template_id,approval_status,verified_at,evidence_revision)
values('a1111111-1111-4111-8111-111111111111','{template}','vladimir-production','10001','10002','11111111-1111-4111-8111-111111111111',1,true,
 '10003','10003','APPROVED',now(),'33333333-3333-4333-8333-333333333333');
"""+s[b:]
# Retain the real receipt/queue/claim/replay checks; commit the synthetic
# fixture for the cross-connection resolve/intent proof, no intent yet.
a=s.index('update crm_private.readable_booking_opt_ins set enabled=false;')
s=s[:a]+"""
select ok((select crm_private.readable_booking_resolver_candidate(id,'v5-proof-worker')->'readable_approval'->>'evidenceRevision'='33333333-3333-4333-8333-333333333333' from proof_outbox),'persistent resolver carries exact revision');
select * from finish();
commit;
"""
# Candidate-private functions receive no API role privileges.
# Defense against accidental execution of the committed synthetic fixture
# outside the explicit local proof session.
assert s.startswith("-- Synthetic-only") and "\nbegin;\n" in s
s=s.replace("begin;", """begin;
DO $proof_guard$
BEGIN
 IF current_setting('vishar.disposable_revision_proof',true) IS DISTINCT FROM 'yes'
 THEN RAISE EXCEPTION 'disposable local revision proof only'; END IF;
END
$proof_guard$;
""",1)
s=s.replace("-- Synthetic-only end-to-end group confirmation. This rolls back and never contacts Meta/Google/Gmail.","-- Disposable local synthetic group confirmation. Commits fixture for separate connections; never run against hosted DB.",1)
print(s,end='')
