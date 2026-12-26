-- Uninstalled candidate. No service role, signing, provider fetch or write.
-- Call with the same authenticated actor JWT later used for Storage.
-- Installed with no EXECUTE for any API role; activation is a later migration.
create or replace function public.gpt_resolve_private_image(
  p_source text, p_parent_id uuid, p_image_id uuid
) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_artist uuid;
  v_conversation public.communication_conversations%rowtype;
  v_path text;
  v_bucket text;
  v_mime text;
  v_size bigint;
  v_manifest_size bigint;
  v_object_id uuid;
  v_object_updated timestamptz;
  v_object_version text;
  v_metadata jsonb;
  v_limit bigint;
begin
  if p_parent_id is null or p_image_id is null or p_source is null
     or p_source not in ('enquiry','project','message') then
    raise exception 'image unavailable' using errcode = '42501';
  end if;
  if p_source = 'message' then
    v_conversation := crm_private.gpt_communication_conversation(p_parent_id);
    v_artist := v_conversation.artist_id;
    v_bucket := 'communication-media';
    v_limit := 8 * 1024 * 1024;
    if v_conversation.channel::text not in ('whatsapp','instagram') then
      raise exception 'image unavailable' using errcode = '42501';
    end if;
    select m.media_path into v_path
      from public.communication_messages m
     where m.id = p_image_id and m.conversation_id = v_conversation.id
       and m.artist_id = v_artist and m.media_state = 'stored'
       and m.message_type = 'image'
       and m.media_path in (
         'artists/' || v_artist || '/messages/' || m.id || '.jpg',
         'artists/' || v_artist || '/messages/' || m.id || '.png',
         'artists/' || v_artist || '/messages/' || m.id || '.webp'
       );
    if v_path is null or not crm_private.communication_media_object_readable(v_path) then
      raise exception 'image unavailable' using errcode = '42501';
    end if;
    v_mime := case when right(v_path,4) = '.jpg' then 'image/jpeg'
                   when right(v_path,4) = '.png' then 'image/png'
                   else 'image/webp' end;
  else
    select c.artist_id into v_artist from crm_private.require_gpt_operational_context('crm') c;
    v_bucket := 'crm-files';
    v_limit := 4 * 1024 * 1024;
    if p_source = 'enquiry' then
      select f.storage_path, f.mime_type, f.byte_size into v_path, v_mime, v_manifest_size
        from public.enquiry_files f join public.enquiries e on e.id = f.enquiry_id
       where f.id = p_image_id and f.enquiry_id = p_parent_id
         and e.artist_id = v_artist and f.upload_state = 'ready';
    else
      select f.storage_path, f.mime_type, f.byte_size into v_path, v_mime, v_manifest_size
        from public.project_files f join public.projects p on p.id = f.project_id
       where f.id = p_image_id and f.project_id = p_parent_id
         and p.artist_id = v_artist and f.upload_state = 'ready';
    end if;
    if v_path is null or not public.crm_storage_object_readable(v_path) then
      raise exception 'image unavailable' using errcode = '42501';
    end if;
  end if;
  select o.id, o.updated_at, to_jsonb(o)->>'version', o.metadata
    into v_object_id, v_object_updated, v_object_version, v_metadata
    from storage.objects o where o.bucket_id = v_bucket and o.name = v_path;
  if v_object_id is null or v_object_updated is null
     or v_mime is null or v_mime not in ('image/jpeg','image/png','image/webp')
     or v_metadata->>'size' is null or v_metadata->>'size' !~ '^[0-9]{1,8}$'
     or v_metadata->>'mimetype' is distinct from v_mime then
    raise exception 'image unavailable' using errcode = '42501';
  end if;
  v_size := (v_metadata->>'size')::bigint;
  if v_size < 1 or v_size > v_limit or
     (p_source <> 'message' and v_manifest_size is distinct from v_size) then
    raise exception 'image unavailable' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'bucket',v_bucket,'path',v_path,'mime_type',v_mime,'byte_size',v_size,
    'object_id',v_object_id,'updated_at',v_object_updated,'version',v_object_version
  );
end;
$$;
revoke all on function public.gpt_resolve_private_image(text,uuid,uuid)
  from public, anon, authenticated, service_role;


-- Metadata-only discovery. A stored row is not proof that its bytes can be
-- downloaded; the original-image reader must still authorize and verify them.
create or replace function public.gpt_list_conversation_images(
  p_conversation_id uuid, p_limit integer default 20
) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_conversation public.communication_conversations%rowtype;
  v_result jsonb;
begin
  if p_conversation_id is null or p_limit is null or p_limit not between 1 and 20 then
    raise exception 'image list unavailable' using errcode = '22023';
  end if;
  v_conversation := crm_private.gpt_communication_conversation(p_conversation_id);
  if v_conversation.channel::text not in ('whatsapp','instagram') then
    raise exception 'image list unavailable' using errcode = '42501';
  end if;
  with recent as (
    select m.id, m.created_at,
      case
        when m.media_state = 'stored' then
          case when crm_private.communication_media_object_readable(m.media_path)
            and exists (
              select 1 from storage.objects o
              where o.bucket_id = 'communication-media' and o.name = m.media_path
            ) then 'stored' else 'unavailable' end
        when m.media_state in ('pending','not_ingested') then m.media_state::text
        else 'unavailable'
      end as availability
    from public.communication_messages m
    where m.conversation_id = v_conversation.id
      and m.artist_id = v_conversation.artist_id
      and m.message_type = 'image'
    order by m.created_at desc, m.id desc
    limit p_limit + 1
  ), numbered as (
    select r.*, row_number() over (order by r.created_at desc, r.id desc) as rn
    from recent r
  )
  select jsonb_build_object(
    'images', coalesce(jsonb_agg(jsonb_build_object(
      'message_id',id,'created_at',created_at,'availability',availability
    ) order by created_at desc,id desc) filter (where rn <= p_limit), '[]'::jsonb),
    'has_more', count(*) > p_limit
  ) into v_result from numbered;
  return v_result;
end;
$$;
revoke all on function public.gpt_list_conversation_images(uuid,integer)
  from public, anon, authenticated, service_role;
