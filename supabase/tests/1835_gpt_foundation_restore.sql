-- 1835_gpt_foundation_restore.sql
--
-- Restore the migration-defined GPT surface after the legacy pre-GPT
-- compatibility tests. Dedicated GPT tests below this point must exercise the
-- actual authenticated grants rather than the temporary legacy fixture.

select no_plan();

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as signature
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (
        p.proname like 'gpt\_%' escape '\'
        or p.proname in (
          'configure_gpt_action_client',
          'configure_gpt_enquiry_read_access',
          'configure_gpt_full_management',
          'configure_gpt_web_research_access',
          'configure_gpt_cloudflare_control_access',
          'configure_gpt_unified_domain_access',
          'get_gpt_action_consent_summary'
        )
      )
      -- #1636 installs these dormant: no migration grants them, so there is
      -- nothing to restore.
      and p.proname not in ('gpt_resolve_private_image', 'gpt_list_conversation_images')
  loop
    execute format('grant execute on function %s to authenticated', r.signature);
  end loop;
end;
$$;

insert into public.artist_integrations (
  artist_id, integration_type, provider, integration_key,
  external_account_label, configuration, is_enabled
) values
  (
    'a1111111-1111-4111-8111-111111111111',
    'gpt', 'openai_gpt_actions', 'vladimir-gpt-actions',
    'Vladimir private GPT',
    '{"capability":"appointments","authentication":"supabase_oauth_2_1"}'::jsonb,
    false
  ),
  (
    'a2222222-2222-4222-8222-222222222222',
    'gpt', 'openai_gpt_actions', 'kristina-gpt-actions',
    'Kristina private GPT',
    '{"capability":"appointments","authentication":"supabase_oauth_2_1"}'::jsonb,
    false
  )
on conflict (artist_id, integration_type, integration_key) do update
set provider = excluded.provider,
    external_account_label = excluded.external_account_label,
    configuration = excluded.configuration,
    is_enabled = excluded.is_enabled;

select ok(
  not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (
        p.proname like 'gpt\_%' escape '\'
        or p.proname in (
          'configure_gpt_action_client',
          'configure_gpt_enquiry_read_access',
          'configure_gpt_full_management',
          'configure_gpt_web_research_access',
          'configure_gpt_cloudflare_control_access',
          'configure_gpt_unified_domain_access',
          'get_gpt_action_consent_summary'
        )
      )
      and p.proname not in ('gpt_resolve_private_image', 'gpt_list_conversation_images')
      and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ),
  'all migration-defined authenticated GPT/consent/configuration grants are restored'
);

select is(
  (select count(*)::int
   from public.artist_integrations
   where integration_type = 'gpt'
     and provider = 'openai_gpt_actions'
     and integration_key in ('vladimir-gpt-actions', 'kristina-gpt-actions')
     and is_enabled = false),
  2,
  'both disabled private-GPT integration metadata rows are restored'
);

select ok(
  not has_function_privilege('anon', 'public.gpt_get_marketing_hub(text,timestamptz,timestamptz,uuid,text,text,uuid,integer)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.gpt_get_marketing_hub(text,timestamptz,timestamptz,uuid,text,text,uuid,integer)', 'EXECUTE'),
  'the dedicated Marketing Hub GPT read is unavailable to anonymous and service roles'
);

-- First-reply is a GPT-only RPC. Check the restored GPT surface here, not
-- in 050, which deliberately tests the historical pre-GPT surface.
select ok(
  has_function_privilege('authenticated', 'public.gpt_get_enquiry_reply_state(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.gpt_get_enquiry_reply_state(uuid)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.gpt_get_enquiry_reply_state(uuid)', 'EXECUTE'),
  'the scoped first-reply GPT read is executable only by authenticated'
);

select * from finish(true);
