-- Only dependency stand-ins; the actual creator/resolver bodies are extracted
-- and patched by exact markers. Never run against a shared database.
CREATE TYPE public.message_template_channel AS ENUM('whatsapp');
CREATE TYPE public.message_classification AS ENUM('service');
CREATE TYPE public.artist_integration_type AS ENUM('whatsapp');
CREATE TYPE public.communication_channel AS ENUM('whatsapp');
CREATE TYPE public.communication_conversation_state AS ENUM('open','closed');
CREATE TYPE public.communication_link_state AS ENUM('linked');
CREATE TYPE public.communication_direction AS ENUM('outbound');
CREATE TYPE public.communication_origin AS ENUM('automation');
CREATE TYPE public.communication_status AS ENUM('queued','sent');
CREATE TYPE public.appointment_type AS ENUM('tattoo_session','in_person_consultation','video_consultation');
CREATE TYPE public.session_status AS ENUM('confirmed','cancelled');
CREATE TYPE public.outbox_kind AS ENUM('whatsapp_message');
CREATE TYPE public.outbox_status AS ENUM('leased','pending');
-- Existing fixture has text session status, preserve canonical enum comparison.
ALTER TABLE public.sessions ALTER COLUMN status TYPE public.session_status USING status::public.session_status;
ALTER TABLE crm_private.booking_cards ADD COLUMN enquiry_id uuid,
 ADD COLUMN appointment_type public.appointment_type NOT NULL DEFAULT 'tattoo_session';
CREATE TABLE crm_private.booking_card_artist_settings(
 artist_id uuid PRIMARY KEY,whatsapp_enabled boolean,
 whatsapp_tattoo_template_name text,whatsapp_template_language text,
 whatsapp_consultation_template_name text,whatsapp_video_template_name text,
 whatsapp_video_template_status text,studio_name text,studio_address text,
 location_latitude numeric,location_longitude numeric
);
CREATE TABLE crm_private.whatsapp_template_proposals(
 artist_id uuid,kind text,template_name text,template_language text,
 approval_status text,provider_template_id text,verified_at timestamptz,last_failure_code text,
 PRIMARY KEY(artist_id,kind)
);
CREATE TABLE public.clients(id uuid PRIMARY KEY,archived_at timestamptz,phone text,full_name text);
CREATE TABLE public.artists(id uuid PRIMARY KEY,is_active boolean,display_name text);
CREATE TABLE public.artist_integrations(artist_id uuid,integration_type public.artist_integration_type,provider text,integration_key text,is_enabled boolean);
CREATE TABLE public.communication_conversations(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),artist_id uuid,channel public.communication_channel,
 integration_key text,external_contact_id text,client_id uuid,enquiry_id uuid,
 link_state public.communication_link_state,state public.communication_conversation_state,
 updated_at timestamptz,last_message_at timestamptz,last_outbound_at timestamptz
);
CREATE TABLE public.communication_messages(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid,artist_id uuid,channel public.communication_channel,
 direction public.communication_direction,origin public.communication_origin,status public.communication_status,
 message_type text,body text,created_by uuid
);
CREATE TABLE crm_private.booking_card_whatsapp_payloads(
 booking_card_id uuid PRIMARY KEY,communication_message_id uuid UNIQUE,
 template_name text,template_language text,body_parameters jsonb,
 location_name text,location_address text,location_latitude numeric,location_longitude numeric,
 confirm_payload text,reschedule_payload text
);
CREATE TABLE public.integration_outbox(
 id uuid PRIMARY KEY,communication_message_id uuid,artist_id uuid,client_id uuid,
 integration_key text,kind public.outbox_kind,status public.outbox_status,
 leased_by text,lease_expires_at timestamptz
);
CREATE FUNCTION crm_private.is_service_backend() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('test.backend',true)='yes',false) $$;
CREATE FUNCTION crm_private.client_send_block_reason(uuid,public.message_template_channel,public.message_classification)
RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.send_block',true),'') $$;
CREATE FUNCTION crm_private.normalize_whatsapp_phone(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT $1 $$;
