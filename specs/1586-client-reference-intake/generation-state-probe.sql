\set ON_ERROR_STOP on
create schema probe;
set search_path=probe,public;
create table gate(enabled boolean not null);
insert into gate values(true);
create table allowed(actor text,artist text,client text,primary key(actor,artist,client));
insert into allowed values('operator','a','c'),('operator','b','d');
create table manifest(
 generation uuid primary key,artist text not null,client text not null,source text not null,request_key text not null,
 path text unique not null,state text not null default 'pending' check(state in ('pending','ready','cancelled')),
 unique(artist,client,request_key));
create unique index one_active_ref on manifest(artist,client,source) where state in ('pending','ready');
create table object_meta(path text primary key,bytes integer,mime text,verified boolean);
create function prepare(p_actor text,p_artist text,p_client text,p_source text,p_key text) returns text language plpgsql as $$
declare m manifest; g uuid;
begin
 if not exists(select 1 from allowed where actor=p_actor and artist=p_artist and client=p_client) then return 'denied'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_artist||':'||p_client,0));
 select * into m from manifest where artist=p_artist and client=p_client and request_key=p_key;
 if found then if m.source<>p_source then return 'conflict'; end if; return m.generation::text; end if;
 if not (select enabled from gate) then return 'disabled'; end if;
 select * into m from manifest where artist=p_artist and client=p_client and source=p_source and state in ('pending','ready');
 if found then return 'active_exists'; end if;
 g:=gen_random_uuid();
 insert into manifest(generation,artist,client,source,request_key,path) values(g,p_artist,p_client,p_source,p_key,'artists/'||p_artist||'/clients/'||p_client||'/references/'||g||'.png');
 return g::text;
end $$;
create function finish(p_actor text,p_id uuid) returns text language plpgsql as $$
declare m manifest;
begin
 select * into m from manifest where generation=p_id for update;
 if not found or not exists(select 1 from allowed where actor=p_actor and artist=m.artist and client=m.client) then return 'denied'; end if;
 if m.state<>'pending' then return m.state; end if;
 if not exists(select 1 from object_meta where path=m.path and bytes between 1 and 4194304 and mime='image/png' and verified) then return 'not_verified'; end if;
 update manifest set state='ready' where generation=p_id and state='pending';
 return 'ready';
end $$;
create function cancel_ref(p_actor text,p_id uuid) returns text language plpgsql as $$
declare m manifest;
begin
 select * into m from manifest where generation=p_id for update;
 if not found or not exists(select 1 from allowed where actor=p_actor and artist=m.artist and client=m.client) then return 'denied'; end if;
 if m.state<>'pending' then return m.state; end if;
 update manifest set state='cancelled' where generation=p_id and state='pending';
 return 'cancelled';
end $$;
create function assert_eq(label text,actual text,expected text) returns void language plpgsql as $$
begin if actual is distinct from expected then raise exception '%: expected %, got %',label,expected,actual; end if; raise notice 'PASS %',label; end $$;
do $$
declare g1 uuid; g2 uuid; g3 uuid; p1 text; p2 text;
begin
 perform assert_eq('unauthorized prepare',prepare('other','a','c','s','k1'),'denied');
 g1:=prepare('operator','a','c','s','k1')::uuid;
 select path into p1 from manifest where generation=g1;
 perform assert_eq('same-key stable generation',prepare('operator','a','c','s','k1'),g1::text);
 perform assert_eq('changed source same key refused',prepare('operator','a','c','different','k1'),'conflict');
 perform assert_eq('duplicate active source',prepare('operator','a','c','s','k2'),'active_exists');
 perform assert_eq('missing object cannot finalize',finish('operator',g1),'not_verified');
 perform assert_eq('unauthorized cancellation',cancel_ref('other',g1),'denied');
 perform assert_eq('cancel terminal',cancel_ref('operator',g1),'cancelled');
 update gate set enabled=false;
 perform assert_eq('disabled new attempt',prepare('operator','a','c','s','k2'),'disabled');
 insert into object_meta values(p1,67,'image/png',true);
 perform assert_eq('late object cannot revive cancelled',finish('operator',g1),'cancelled');
 perform assert_eq('retry old key retains cancelled generation',prepare('operator','a','c','s','k1'),g1::text);
 update gate set enabled=true;
 g2:=prepare('operator','a','c','s','k2')::uuid;
 select path into p2 from manifest where generation=g2;
 perform assert_eq('new generation distinct object path',(p1<>p2)::text,'true');
 perform assert_eq('old object cannot finalize new generation',finish('operator',g2),'not_verified');
 insert into object_meta values(p2,4194305,'image/png',true);
 perform assert_eq('oversize object refused',finish('operator',g2),'not_verified');
 update object_meta set bytes=67,verified=false where path=p2;
 perform assert_eq('unverified bytes refused',finish('operator',g2),'not_verified');
 update object_meta set verified=true where path=p2;
 perform assert_eq('other actor cannot finalize',finish('other',g2),'denied');
 perform assert_eq('valid generation finalized',finish('operator',g2),'ready');
 perform assert_eq('lost finalize response replays ready',finish('operator',g2),'ready');
 perform assert_eq('late cancel cannot undo ready',cancel_ref('operator',g2),'ready');
 perform assert_eq('old generation remains cancelled',finish('operator',g1),'cancelled');
 perform assert_eq('only one ready reference',(select count(*)::text from manifest where state='ready' and artist='a' and client='c' and source='s'),'1');
 perform assert_eq('late object retained for reconciliation',(select count(*)::text from object_meta where path=p1),'1');
 perform assert_eq('ready object retained',(select count(*)::text from object_meta where path=p2),'1');
 delete from allowed where actor='operator' and artist='a';
 perform assert_eq('revoked access no receipt',finish('operator',g2),'denied');
 perform assert_eq('revoked access no replay',prepare('operator','a','c','s','k2'),'denied');
end $$;
select 'GENERATION_MODEL_PASS: 24 assertions, native PostgreSQL; no actual storage bytes or installed CRM';
