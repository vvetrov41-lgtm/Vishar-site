-- Break-glass for 20261223084100 only; see database-release.md. Not a migration
-- and run by no workflow. Needs the owner's explicit exception for the incident.
-- Revokes every non-owner EXECUTE on the two functions. Touches no history.
begin;
set local lock_timeout = '2s';
do $$
declare
  f regprocedure;
  g record;
begin
  foreach f in array array[
    to_regprocedure('public.gpt_resolve_private_image(text,uuid,uuid)'),
    to_regprocedure('public.gpt_list_conversation_images(uuid,integer)')]
  loop
    continue when f is null;
    execute format('revoke all on function %s from public cascade', f);
    for g in
      select distinct r.rolname from pg_proc p
      cross join lateral aclexplode(p.proacl) a
      join pg_roles r on r.oid = a.grantee
      where p.oid = f and a.grantee <> p.proowner
    loop
      execute format('revoke all on function %s from %I cascade', f, g.rolname);
    end loop;
  end loop;
end;
$$;
commit;
