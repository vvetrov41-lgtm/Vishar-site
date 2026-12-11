"""Patch the installed send-intent RPC and add the v5-only recheck.
For the rollback-only installed-schema proof; temporary opt-in rows are not
a permanent cross-connection authority. No new RPC or production migration.
"""
from pathlib import Path
import re
root=Path(__file__).resolve().parents[2]
s=(root/'supabase/migrations/20261106184619_instagram_annual_welcome.sql').read_text()
m=re.search(r'create or replace function public\.service_begin_communication_send\(.*?\$\$;',s,re.I|re.S)
assert m
s=m.group()
changes=[]
def once(s,a,b):
    assert s.count(a)==1,(a,s.count(a))
    changes.append((a,b))
    return s.replace(a,b,1)
s=once(s,' c public.communication_conversations%rowtype;',
 ''' c public.communication_conversations%rowtype;
 v_readable_name text;
 v_readable_ok boolean;
 v_readable_deadline timestamptz;''')
marker=" if v_job.dedupe_key like 'instagram:welcome:%' then"
s=once(s,marker,""" -- Only new v5 booking messages enter this branch. The existing outbox lock
 -- is already held; current private approval/opt-in rows must also be locked
 -- when the authority is promoted from temporary to permanent storage.
 if v_job.kind='whatsapp_message' then
   select p.template_name into v_readable_name
   from crm_private.booking_card_whatsapp_payloads p
   where p.communication_message_id=v_job.communication_message_id;
   if v_readable_name ~ '^booking_card_tattoo_cash_(single|pair|group)' then
     if v_job.lease_expires_at<=clock_timestamp() then
       return jsonb_build_object('proceed',false,'reason','readable_booking_ineligible');
     end if;
     -- Serialize revocation/readback with intent on the same rows.
     perform 1 from pg_temp.readable_booking_opt_ins x
     where x.artist_id=v_job.artist_id and x.template_name=v_readable_name for share;
     select p.verified_at+interval '24 hours' into v_readable_deadline
     from crm_private.whatsapp_template_proposals p
     where p.artist_id=v_job.artist_id and p.template_name=v_readable_name
       and p.kind=replace(v_readable_name,'booking_card_tattoo','booking_tattoo')
     for share;
     select q.delivery_allowed into v_readable_ok
     from public.service_resolve_whatsapp_booking_card_payload(p_outbox_id,p_worker_id) q;
     if not coalesce(v_readable_ok,false)
       or v_readable_deadline is null or v_readable_deadline<=clock_timestamp()
     then
       return jsonb_build_object('proceed',false,'reason','readable_booking_ineligible');
     end if;
   end if;
 end if;
"""+marker)
s=once(s," return jsonb_build_object('proceed',true);",""" if v_readable_deadline is not null then
   return jsonb_build_object('proceed',true,'readable_approval_deadline',v_readable_deadline);
 end if;
 return jsonb_build_object('proceed',true);""")
# Apply only the three exact edits to the installed function definition,
# preserving later canonical additions, including the review-request guard.
# The original body is merely used to validate marker uniqueness.
print("DO $readable_patch$\nDECLARE v_def text;\nBEGIN")
print("  v_def:=pg_get_functiondef('public.service_begin_communication_send(uuid,text)'::regprocedure);")
print("  if position('crm_private.review_meta_delivery_allowed(v_job.communication_message_id)' in v_def)=0 then raise exception 'review guard missing from installed intent'; end if;")
for a,b in changes:
    assert '$anchor$' not in a+b and '$replacement$' not in a+b
    print("  if (length(v_def)-length(replace(v_def,$anchor$"+a+"$anchor$,'')))<>length($anchor$"+a+"$anchor$) then raise exception 'readable intent anchor drift'; end if;")
    print("  v_def:=replace(v_def,$anchor$"+a+"$anchor$,$replacement$"+b+"$replacement$);")
print("  execute v_def;\nEND;\n$readable_patch$;")
