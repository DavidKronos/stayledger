CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);

CREATE TABLE IF NOT EXISTS listings (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  name text NOT NULL,
  area text NOT NULL DEFAULT '',
  example boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS listings_user_idx ON listings(user_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS bookings (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  listing_id text NOT NULL REFERENCES listings(id),
  platform text NOT NULL CHECK (platform IN ('airbnb', 'booking')),
  guest text NOT NULL,
  guests integer NOT NULL DEFAULT 1 CHECK (guests >= 1),
  check_in date NOT NULL,
  check_out date NOT NULL,
  total numeric(12,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'pending', 'cancelled')),
  ref text NOT NULL DEFAULT '',
  confirmation_code text NOT NULL DEFAULT '',
  ical_uid text,
  source_platform text,
  notes text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,
  example boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK (check_out > check_in)
);
CREATE INDEX IF NOT EXISTS bookings_user_dates_idx ON bookings(user_id, check_in, check_out) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS bookings_listing_dates_idx ON bookings(listing_id, check_in, check_out) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bookings_external_ref_uq ON bookings(user_id,listing_id,platform,ref) WHERE ref <> '' AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS channel_links (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  listing_id text NOT NULL REFERENCES listings(id),
  platform text NOT NULL CHECK (platform IN ('airbnb', 'booking')),
  feed_url text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  last_etag text,
  last_status text,
  last_synced_at timestamptz,
  last_sync_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS channel_links_sync_idx ON channel_links(enabled, last_synced_at) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS ledger_entries (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  booking_id text REFERENCES bookings(id),
  listing_id text REFERENCES listings(id),
  entry_date date NOT NULL DEFAULT current_date,
  accrual_date date,
  type text NOT NULL CHECK (type IN ('income', 'expense', 'tax', 'adjustment', 'gross_payout', 'host_service_fee', 'guest_service_fee', 'cleaning_fee', 'tax_collected', 'tax_withheld', 'refund', 'payout_received')),
  description text NOT NULL,
  amount numeric(12,2) NOT NULL,
  currency char(3) NOT NULL DEFAULT 'INR',
  amount_base_minor bigint,
  base_currency char(3) NOT NULL DEFAULT 'INR',
  fx_rate numeric(18,8),
  fx_source text,
  source text NOT NULL DEFAULT 'manual',
  source_ref text,
  financial_year text,
  memo text NOT NULL DEFAULT '',
  reverses_entry_id text REFERENCES ledger_entries(id),
  occurred_on date NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ledger_user_date_idx ON ledger_entries(user_id, occurred_on);

CREATE TABLE IF NOT EXISTS settings (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  currency char(3) NOT NULL DEFAULT 'INR',
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  tax_rate numeric(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS documents (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  kind text NOT NULL,
  filename text NOT NULL,
  sha256 char(64) NOT NULL,
  storage_key text NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  parsed_summary jsonb,
  UNIQUE(user_id, sha256)
);
CREATE TABLE IF NOT EXISTS expenses (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  listing_id text REFERENCES listings(id),
  category text NOT NULL,
  vendor text NOT NULL DEFAULT '',
  amount_minor bigint NOT NULL,
  currency char(3) NOT NULL,
  incurred_on date NOT NULL,
  receipt_file_id text REFERENCES documents(id),
  memo text NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS conflicts (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  listing_id text NOT NULL REFERENCES listings(id),
  booking_a_id text NOT NULL REFERENCES bookings(id),
  booking_b_id text NOT NULL REFERENCES bookings(id),
  resolved_at timestamptz,
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(booking_a_id, booking_b_id)
);
CREATE TABLE IF NOT EXISTS ical_exports (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  listing_id text NOT NULL REFERENCES listings(id),
  platform text NOT NULL CHECK (platform IN ('airbnb', 'booking')),
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS ical_exports_user_idx ON ical_exports(user_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  user_id text REFERENCES users(id),
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text NOT NULL,
  before_data jsonb,
  after_data jsonb,
  request_id text,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now(),
  previous_hash text,
  hash text NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_log_user_idx ON audit_log(user_id, id DESC);

CREATE OR REPLACE FUNCTION prevent_ledger_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger entries are append-only';
END;
$$;
DROP TRIGGER IF EXISTS ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER ledger_entries_immutable BEFORE UPDATE OR DELETE ON ledger_entries
FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

CREATE OR REPLACE FUNCTION chain_audit_hash() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous text;
BEGIN
  PERFORM pg_advisory_xact_lock(731904221);
  SELECT hash INTO previous FROM audit_log ORDER BY id DESC LIMIT 1;
  NEW.previous_hash := previous;
  NEW.hash := encode(digest(coalesce(previous, '') || '|' || NEW.user_id || '|' || NEW.action || '|' || NEW.entity || '|' || NEW.entity_id || '|' || coalesce(NEW.before_data::text, '') || '|' || coalesce(NEW.after_data::text, '') || '|' || NEW.created_at::text, 'sha256'), 'hex');
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION prevent_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS audit_entries_immutable ON audit_log;
CREATE TRIGGER audit_entries_immutable BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION prevent_audit_mutation();
DROP TRIGGER IF EXISTS audit_hash_chain ON audit_log;
CREATE TRIGGER audit_hash_chain BEFORE INSERT ON audit_log
FOR EACH ROW EXECUTE FUNCTION chain_audit_hash();

CREATE OR REPLACE FUNCTION capture_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_data jsonb; new_data jsonb; actor text; row_id text;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_data := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN new_data := to_jsonb(NEW); END IF;
  actor := coalesce(new_data->>'user_id', old_data->>'user_id');
  row_id := coalesce(new_data->>'id', old_data->>'id', actor);
  INSERT INTO audit_log(user_id, action, entity, entity_id, before_data, after_data)
    VALUES (actor, TG_OP, TG_TABLE_NAME, row_id, old_data, new_data);
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['listings', 'bookings', 'channel_links', 'ledger_entries', 'settings', 'documents', 'expenses', 'conflicts', 'ical_exports'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS audit_%I ON %I', table_name, table_name);
    EXECUTE format('CREATE TRIGGER audit_%I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION capture_audit_change()', table_name, table_name);
  END LOOP;
END;
$$;


