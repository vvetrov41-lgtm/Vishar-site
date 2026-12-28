-- #1636: forward activation grants for exactly two already-installed read RPCs.
-- Must follow the dormant AI evidence migration in normal ledger order.
-- The Worker remains default-off unless its independently reviewed image-only
-- catalogue rollout is admitted. No source data, policies, or paths change.
set local lock_timeout = '2s';
set local statement_timeout = '15s';
do $$
declare f regprocedure; actual text; expected text;
begin
  if current_user <> 'postgres' then raise exception 'unexpected migration owner'; end if;
  foreach f in array array[
    to_regprocedure('public.gpt_resolve_private_image(text,uuid,uuid)'),
    to_regprocedure('public.gpt_list_conversation_images(uuid,integer)')]
  loop
    if f is null then raise exception 'private image function missing'; end if;
    expected := case when f = to_regprocedure('public.gpt_resolve_private_image(text,uuid,uuid)')
      then '1e5ea0fbcf463aa092746d71bd6b0d9de88e934ba79954772ac2c5656a6c2d8f'
      else '8e66b3e8b0ad551d4b817385aa2af4bf0c0305fec613ee72f6b94c92ccdd7866' end;
    select encode(sha256(convert_to(pg_get_functiondef(p.oid) || E'\n-- owner: ' || pg_get_userbyid(p.proowner)
      || E'\n-- acl: ' || coalesce(p.proacl::text,''),'UTF8')),'hex') into actual from pg_proc p where p.oid=f;
    if actual is distinct from expected then raise exception 'private image function or dormant ACL differs'; end if;
    if exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator')
      and pg_has_role(r.oid,'postgres','member')) then raise exception 'unexpected owner role inheritance'; end if;
  end loop;
end $$;
grant execute on function public.gpt_resolve_private_image(text,uuid,uuid) to authenticated;
grant execute on function public.gpt_list_conversation_images(uuid,integer) to authenticated;
do $$
declare f regprocedure; actual text; expected text;
begin
  foreach f in array array[
    'public.gpt_resolve_private_image(text,uuid,uuid)'::regprocedure,
    'public.gpt_list_conversation_images(uuid,integer)'::regprocedure]
  loop
    expected := case when f = 'public.gpt_resolve_private_image(text,uuid,uuid)'::regprocedure
      then 'be95a859e921586456d77e92db5465d1df2db776fe977b8ca15898e87c26fdf0'
      else 'd5fd98a95f023b7292f7b88201bc98c405dee1cf053db079ad706b486b1df5c3' end;
    select encode(sha256(convert_to(pg_get_functiondef(p.oid) || E'\n-- owner: ' || pg_get_userbyid(p.proowner)
      || E'\n-- acl: ' || coalesce(p.proacl::text,''),'UTF8')),'hex') into actual from pg_proc p where p.oid=f;
    if actual is distinct from expected or not has_function_privilege('authenticated',f,'EXECUTE')
      or exists(select 1 from pg_roles r where r.rolname in ('anon','service_role','authenticator')
        and has_function_privilege(r.oid,f,'EXECUTE')) then raise exception 'private image activation ACL differs'; end if;
  end loop;
end $$;
