-- Additive read-only first-reply summary. Existing enquiry and attestation RPCs stay unchanged.
create function public.gpt_get_enquiry_reply_state(p_enquiry_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_artist_id uuid;
begin
  select c.artist_id into v_artist_id from crm_private.require_gpt_enquiry_context() c;
  if v_artist_id is null then
    raise exception 'active artist scope required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.enquiries e
    where e.id = p_enquiry_id and e.artist_id = v_artist_id and e.intake_state = 'complete'
  ) then
    raise exception 'enquiry not found in active artist scope' using errcode = '23503';
  end if;
  return public.get_enquiry_reply_state(p_enquiry_id);
end;
$function$;
revoke all on function public.gpt_get_enquiry_reply_state(uuid) from public, anon, authenticated, service_role;
grant execute on function public.gpt_get_enquiry_reply_state(uuid) to authenticated;
