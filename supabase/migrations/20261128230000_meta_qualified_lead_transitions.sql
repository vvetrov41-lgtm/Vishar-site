-- Qualify consented Meta leads at every supported CRM milestone, including direct paid bookings.
-- enqueue_meta_event retains consent, artist ownership and one event per enquiry.
create or replace function crm_private.enqueue_meta_on_enquiry_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $function$
begin
  if new.intake_state = 'complete'
     and old.intake_state is distinct from 'complete' then
    perform crm_private.enqueue_meta_event(new.id, 'Lead', new.updated_at, null);
  end if;

  if new.status in ('accepted', 'quote_sent', 'deposit_requested', 'deposit_paid', 'converted')
     and old.status is distinct from new.status then
    perform crm_private.enqueue_meta_event(new.id, 'QualifiedLead', new.updated_at, null);
  end if;

  return new;
end;
$function$;

create or replace function crm_private.enqueue_meta_on_project_deposit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $function$
begin
  if new.enquiry_id is null or new.deposit_status <> 'paid' then
    return new;
  end if;

  if tg_op = 'INSERT'
     or old.deposit_status is distinct from 'paid' then
    -- A direct paid booking can bypass the enquiry status trigger entirely.
    perform crm_private.enqueue_meta_event(
      new.enquiry_id, 'QualifiedLead', new.updated_at, null
    );
    perform crm_private.enqueue_meta_event(
      new.enquiry_id, 'BookedClient', new.updated_at, new.id
    );
  end if;

  return new;
end;
$function$;
