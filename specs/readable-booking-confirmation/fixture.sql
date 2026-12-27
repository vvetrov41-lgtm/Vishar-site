-- Minimal synthetic catalogue for the rollback-only candidate. The harness
-- loads the exact canonical money and group validity functions from migrations.
CREATE SCHEMA crm_private;
CREATE TABLE crm_private.booking_cards(
  id uuid PRIMARY KEY, session_id uuid, artist_id uuid, client_id uuid,
  card_kind text, superseded_at timestamptz, calendar_version int,
  start_at timestamptz, end_at timestamptz, timezone text, currency text,
  session_price numeric, deposit_paid numeric, remaining_balance numeric
);
CREATE TABLE crm_private.booking_card_groups(group_id uuid PRIMARY KEY,anchor_card_id uuid,member_snapshot jsonb);
CREATE TABLE public.session_deposit_groups(id uuid PRIMARY KEY,payment_request_id uuid,session_count int,artist_id uuid,client_id uuid);
CREATE TABLE public.payment_requests(id uuid PRIMARY KEY,status text);
CREATE TABLE public.session_deposit_group_members(group_id uuid,session_id uuid,released_at timestamptz);
CREATE TABLE public.sessions(id uuid PRIMARY KEY,artist_id uuid,client_id uuid,status text,start_at timestamptz,end_at timestamptz,calendar_version int);
