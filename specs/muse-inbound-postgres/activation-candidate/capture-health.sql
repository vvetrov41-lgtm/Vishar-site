-- Local rollback-only prototype. No migration, grants to runtime roles or activation.
create table muse_inbound.capture_health_candidate (
 binding_id uuid primary key references muse_inbound.bindings(id) on delete cascade,
 lease_epoch bigint not null,
 revision bigint not null,
 state text not null check(state in ('running','progress','complete','held','unverified')),
 attempted_at timestamptz,
 confirmed_at timestamptz,
 check(state <> 'running' or attempted_at is not null)
);
alter table muse_inbound.capture_health_candidate enable row level security;
revoke all on muse_inbound.capture_health_candidate from public,anon,authenticated,service_role;
create function muse_inbound.capture_health_candidate_track() returns trigger
language plpgsql security invoker set search_path=pg_catalog as $$
declare next_state text; attempt timestamptz; confirmation timestamptz;
begin
 -- Only observations of installed binding transitions; no additional provider requests.
 if not new.active then
   delete from muse_inbound.capture_health_candidate where binding_id=new.id;
   return new;
 end if;
 if new.gap then next_state:='held';
 elsif old.gap or not old.active then next_state:='unverified';
 elsif new.lease_epoch>old.lease_epoch and new.revision=old.revision then
   next_state:='running'; attempt:=clock_timestamp();
 elsif new.lease_epoch=old.lease_epoch and new.revision=old.revision+1 then
   next_state:=case when new.page='' then 'complete' else 'progress' end;
   confirmation:=clock_timestamp();
 else return new;
 end if;
 insert into muse_inbound.capture_health_candidate as h(binding_id,lease_epoch,revision,state,attempted_at,confirmed_at)
 values(new.id,new.lease_epoch,new.revision,next_state,attempt,confirmation)
 on conflict(binding_id) do update set lease_epoch=excluded.lease_epoch,revision=excluded.revision,state=excluded.state,
 attempted_at=case when excluded.state='running' then excluded.attempted_at when excluded.state='unverified' then null else h.attempted_at end,
 confirmed_at=case when excluded.state='unverified' then null else coalesce(excluded.confirmed_at,h.confirmed_at) end;
 return new;
end;
$$;
revoke all on function muse_inbound.capture_health_candidate_track() from public,anon,authenticated,service_role;
create trigger capture_health_candidate_track after update on muse_inbound.bindings for each row execute function muse_inbound.capture_health_candidate_track();
-- Private prototype projection. Deployment would require an authorized, scoped
-- operator wrapper and independently reviewed activation/freshness policy.
create function muse_inbound.capture_health_candidate_read(p_artist uuid)
returns table(status text, last_attempt_at timestamptz, last_confirmed_at timestamptz)
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
 if auth.uid() is null or p_artist is null or not coalesce(public.can_access_artist(p_artist),false) then
   raise exception using errcode='42501',message='artist_scope_denied';
 end if;
 return query
 select case when not i.is_enabled then 'disabled'
   when r.active_count is distinct from 1::bigint or r.binding_id is null or not coalesce(b.active,false) or b.account_id is null or a.artist_id is distinct from p_artist or a.channel is distinct from 'gmail' or r.mailbox_email is distinct from lower(btrim(i.external_account_label)) then 'unverified'
   when b.gap then 'held'
   when h.binding_id is null or h.revision is distinct from b.revision or h.lease_epoch is distinct from b.lease_epoch then 'unverified'
   when h.state='running' and b.lease_until<=statement_timestamp() then 'unconfirmed'
   else h.state end,
 case when i.is_enabled and r.active_count=1 and b.active and a.artist_id=p_artist and a.channel='gmail' and r.mailbox_email=lower(btrim(i.external_account_label)) and h.lease_epoch=b.lease_epoch and h.revision=b.revision then h.attempted_at end,
 case when i.is_enabled and r.active_count=1 and b.active and a.artist_id=p_artist and a.channel='gmail' and r.mailbox_email=lower(btrim(i.external_account_label)) and h.lease_epoch=b.lease_epoch and h.revision=b.revision then h.confirmed_at end
 from public.artist_integrations i
 left join lateral (
   select count(*) over () as active_count, gr.binding_id,gr.mailbox_email
   from muse_inbound.gmail_routes gr join muse_inbound.bindings gb on gb.id=gr.binding_id and gb.active
   where gr.integration_id=i.id order by gr.binding_id limit 1
 ) r on true
 left join muse_inbound.bindings b on b.id=r.binding_id and b.active
 left join muse_inbound.accounts a on a.id=b.account_id
 left join muse_inbound.capture_health_candidate h on h.binding_id=b.id
 where i.artist_id=p_artist and i.integration_type='email' and i.provider='google';
end;
$$;
revoke all on function muse_inbound.capture_health_candidate_read(uuid) from public,anon,authenticated,service_role;
