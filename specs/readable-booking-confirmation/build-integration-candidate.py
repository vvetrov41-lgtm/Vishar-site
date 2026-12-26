"""Extract exact canonical function bodies; emit disposable SQL only."""
import re
from pathlib import Path
def extract(path,name,delimiter):
    s=Path(path).read_text()
    m=re.search(r"create or replace function "+re.escape(name)+r"\(.*?"+re.escape(delimiter)+r";",s,re.I|re.S)
    assert m,name
    return m.group()
def once(s,a,b):
    assert s.count(a)==1,(a,s.count(a))
    return s.replace(a,b,1)
base='supabase/migrations/'
for name,delim,path in [
 ('crm_private.booking_group_card_summary','$$','20261015140000_grouped_booking_card_foundation.sql'),
 ('crm_private.booking_group_card_compact_money','$function$','20261206152000_grouped_manual_session_deposit_receipt.sql')]:
    print(extract(base+path,name,delim))
s=extract(base+'20261206152000_grouped_manual_session_deposit_receipt.sql','crm_private.create_booking_card_whatsapp','$function$')
s=once(s,'  v_grouped boolean := false;','  v_grouped boolean := false;\n  v_readable jsonb;\n  v_use_readable boolean := false;')
s=once(s,"    v_template_name := v_settings.whatsapp_tattoo_template_name;","""    v_template_name := v_settings.whatsapp_tattoo_template_name;
    v_readable := pg_temp.readable_booking_parameters(v_card.id,v_first_name);
    v_use_readable := pg_temp.readable_booking_approved(v_card.artist_id,
      v_readable->>'template_name',v_settings.whatsapp_template_language,v_integration_key);
    if v_use_readable then
      v_template_name := v_readable->>'template_name';
      v_parameters := v_readable->'body_parameters';
      v_body := v_readable->>'rendered_text';
    else""")
s=once(s,"           else '' end;\n  elsif v_card.card_kind = 'consultation_booked'","           else '' end;\n    end if;\n  elsif v_card.card_kind = 'consultation_booked'")
s=once(s,"  if v_template_name is null or v_template_name not in","  if not v_use_readable and (v_template_name is null or v_template_name not in")
s=once(s,"'booking_card_video_consultation_v2') then\n    return null; -- fail closed","'booking_card_video_consultation_v2')) then\n    return null; -- fail closed")
print(s)
s=extract(base+'20261129230000_activate_clean_whatsapp_client_copy.sql','public.service_resolve_whatsapp_booking_card_payload','$function$')
# Enclose only the existing identity/settings predicate in an OR branch;
# every preceding lease/ownership/current-card/status condition remains shared.
s=once(s,"        and p.template_name in\n","        and ((p.template_name in\n")
s=once(s,"        )\n      )\n    end as delivery_allowed","""        ))
        or (b.card_kind='tattoo_deposit_paid'
          and c.artist_id=o.artist_id and c.channel='whatsapp'::public.communication_channel
          and c.client_id is not distinct from b.client_id
          and c.state='open'::public.communication_conversation_state
          and pg_temp.readable_booking_payload_valid(b.id,o.artist_id,p.template_name,
            p.template_language,c.integration_key,p.body_parameters,m.body)))
      )
    end as delivery_allowed""")
s=once(s,"  left join crm_private.booking_card_whatsapp_payloads p\n","  left join public.communication_conversations c on c.id=m.conversation_id\n  left join crm_private.booking_card_whatsapp_payloads p\n")
print(s)
