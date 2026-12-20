-- m7 admin: the platform admin's own sign-in (a TOTP second step and a cookie
-- session), the time-boxed entry into a merchant's store, the erasure of a
-- shopper's personal data, and the purge of a store closed for good (spec 8,
-- 13.5, 17: UI-9, SEC-10, SEC-12). Runs as arabfy_migrator. Backward-compatible
-- by construction (spec 6): tables, columns, functions and grants are added, and
-- the one trigger that is changed keeps its old function for every ordinary write.
--
-- Platform tables (no store_id, so no row level security; isolation is by
-- privilege, like accounts and sessions): admin_mfa, admin_recovery_codes,
-- admin_sessions. They belong to a person (a platform admin), not to a store.
-- Store table: admin_impersonations, with its store_id, row level security and
-- the platform_read policy the bearer lookup of an entry needs (checkout_sessions
-- does the same for its token).

-- ---------------------------------------------------------------------------
-- The second step. The TOTP secret has to be read back to check a code, so it
-- is stored as is (base32) and guarded by privilege: only the application role
-- reads it, the platform role never does. `last_step` is the newest 30-second
-- step a code was accepted for: a code works once, and an entry into a store
-- needs a code newer than the sign-in's (a FRESH check).
-- ---------------------------------------------------------------------------
CREATE TABLE admin_mfa (
  account_id uuid PRIMARY KEY REFERENCES accounts (id),
  secret text NOT NULL,
  confirmed_at timestamptz,
  last_step bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  CONSTRAINT admin_mfa_secret_check CHECK (secret ~ '^[A-Z2-7]{32}$')
);
REVOKE ALL ON admin_mfa FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT ON admin_mfa TO arabfy_app;
GRANT UPDATE (secret, confirmed_at, last_step) ON admin_mfa TO arabfy_app;

-- The sheet of recovery codes: only the salted hash is kept, and a code is spent once.
CREATE TABLE admin_recovery_codes (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id),
  code_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX admin_recovery_codes_account_idx ON admin_recovery_codes (account_id);
REVOKE ALL ON admin_recovery_codes FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT ON admin_recovery_codes TO arabfy_app;
GRANT UPDATE (used_at, revoked_at) ON admin_recovery_codes TO arabfy_app;

-- The admin host's cookie session. Only the SHA-256 of the token is kept. The CSRF
-- token is derived from that hash by the application, so nothing more is stored.
CREATE TABLE admin_sessions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id),
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT admin_sessions_token_key UNIQUE (token_hash),
  CONSTRAINT admin_sessions_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$')
);
CREATE INDEX admin_sessions_account_idx ON admin_sessions (account_id);
REVOKE ALL ON admin_sessions FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT, DELETE ON admin_sessions TO arabfy_app;
GRANT UPDATE (last_seen_at, expires_at, revoked_at) ON admin_sessions TO arabfy_app;

-- ---------------------------------------------------------------------------
-- admin_impersonations: an admin's entry into a store (UI-9). One row per entry:
-- who, why (a written reason), until when (30 minutes, the application's clock).
-- A row is never edited but for the moment it ended, and never deleted. The
-- token is the entry's bearer key for the merchant panel, kept as its hash.
-- ---------------------------------------------------------------------------
CREATE TABLE admin_impersonations (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  admin_account_id uuid NOT NULL REFERENCES accounts (id),
  reason text NOT NULL,
  token_hash text NOT NULL,
  started_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  PRIMARY KEY (store_id, id),
  CONSTRAINT admin_impersonations_token_key UNIQUE (token_hash),
  CONSTRAINT admin_impersonations_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT admin_impersonations_reason_check CHECK (btrim(reason) <> '' AND char_length(reason) <= 500),
  CONSTRAINT admin_impersonations_span_check CHECK (expires_at > started_at AND expires_at <= started_at + interval '30 minutes')
);
CREATE INDEX admin_impersonations_admin_idx ON admin_impersonations (store_id, admin_account_id, expires_at);

ALTER TABLE admin_impersonations ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_impersonations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON admin_impersonations
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The merchant panel's bearer token names no store: the platform role finds the entry by its hash.
CREATE POLICY platform_read ON admin_impersonations FOR SELECT TO arabfy_platform USING (true);
REVOKE UPDATE, DELETE, TRUNCATE ON admin_impersonations FROM arabfy_app, arabfy_platform;
GRANT UPDATE (ended_at) ON admin_impersonations TO arabfy_app;

-- ---------------------------------------------------------------------------
-- Service requests ("اطلب متجرك"): the admin marks one replied or closed.
-- ---------------------------------------------------------------------------
-- The table stays closed to the app role (a request is a record nobody edits: test/compat); the one
-- move that is allowed, a status, goes through this function, which changes nothing else.
CREATE FUNCTION set_service_request_status(p_id uuid, p_status text, p_at timestamptz) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  n integer;
BEGIN
  IF p_status NOT IN ('pending', 'replied', 'closed') THEN
    RAISE EXCEPTION 'unknown status' USING ERRCODE = '22023';
  END IF;
  UPDATE service_requests SET status = p_status, updated_at = p_at WHERE id = p_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END;
$$;
REVOKE ALL ON FUNCTION set_service_request_status(uuid, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_service_request_status(uuid, text, timestamptz) TO arabfy_app;

-- ---------------------------------------------------------------------------
-- Erasure (SEC-10, SEC-12). What an order says about a shopper is the shopper's
-- name, phone, e-mail, the address it was placed from and the address to deliver
-- to. The guard of 0017 refuses any change to the phone and the address of
-- placement, and nobody may delete an order or its address, so erasure is a
-- door of its own: a SECURITY DEFINER function, and a second guard that takes
-- over from the first ONLY when that function (running as the table's owner)
-- says so and ONLY for those columns. The amounts, the lines and the history
-- stay. An application connection that sets the flag itself is refused: it is
-- not the owner.
-- ---------------------------------------------------------------------------
CREATE FUNCTION orders_erasure_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_user <> (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = TG_RELID) THEN
    RAISE EXCEPTION 'orders.immutable: only the erasure function may rewrite a shopper''s details' USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - 'phone' - 'contact_name' - 'contact_email' - 'placed_ip')
     IS DISTINCT FROM (to_jsonb(OLD) - 'phone' - 'contact_name' - 'contact_email' - 'placed_ip') THEN
    RAISE EXCEPTION 'orders.immutable: erasure changes the shopper''s details and nothing else' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- The old guard keeps every ordinary write; the new one takes the erasure's.
DROP TRIGGER orders_guard_update ON orders;
CREATE TRIGGER orders_guard_update BEFORE UPDATE ON orders
  FOR EACH ROW WHEN (coalesce(current_setting('app.order_erasure', true), '') <> 'on')
  EXECUTE FUNCTION orders_guard_update();
CREATE TRIGGER orders_guard_erasure BEFORE UPDATE ON orders
  FOR EACH ROW WHEN (coalesce(current_setting('app.order_erasure', true), '') = 'on')
  EXECUTE FUNCTION orders_erasure_guard();

-- One shopper, by phone, in the store this transaction was opened for.
CREATE FUNCTION erase_shopper(p_store uuid, p_phone text) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  affected uuid[];
  erased integer;
BEGIN
  IF p_store IS DISTINCT FROM NULLIF(current_setting('app.store_id', true), '')::uuid THEN
    RAISE EXCEPTION 'erase_shopper: not the store of this transaction' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT coalesce(array_agg(id), '{}') INTO affected FROM orders WHERE store_id = p_store AND phone = p_phone;
  PERFORM set_config('app.order_erasure', 'on', true);
  UPDATE orders SET phone = '+00000000', contact_name = '—', contact_email = '', placed_ip = '0.0.0.0'
   WHERE store_id = p_store AND id = ANY (affected);
  GET DIAGNOSTICS erased = ROW_COUNT;
  PERFORM set_config('app.order_erasure', 'off', true);
  UPDATE order_addresses SET city = '—', line1 = '—', line2 = '', notes = ''
   WHERE store_id = p_store AND order_id = ANY (affected);
  DELETE FROM order_blocklist WHERE store_id = p_store AND phone = p_phone;
  DELETE FROM order_phone_returns WHERE store_id = p_store AND phone = p_phone;
  RETURN erased;
END
$$;
REVOKE ALL ON FUNCTION erase_shopper(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION erase_shopper(uuid, text) TO arabfy_app;

-- ---------------------------------------------------------------------------
-- The purge of a store deleted 30 days after it was closed (SEC-12): every
-- shopper's details, the contact messages, the attached files and the media
-- library's rows. The files on disk are the worker's (a port); this function
-- answers nothing about them. It runs only for a store that is deleted, in that
-- store's own transaction, and records when it was done so a crash between the
-- deletion and the purge is found again.
-- ---------------------------------------------------------------------------
ALTER TABLE stores ADD COLUMN data_purged_at timestamptz;
CREATE INDEX stores_unpurged_idx ON stores (deleted_at) WHERE status = 'deleted' AND data_purged_at IS NULL;

CREATE FUNCTION purge_store_data(p_store uuid, p_at timestamptz) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_store IS DISTINCT FROM NULLIF(current_setting('app.store_id', true), '')::uuid THEN
    RAISE EXCEPTION 'purge_store_data: not the store of this transaction' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM stores WHERE id = p_store AND status = 'deleted') THEN
    RAISE EXCEPTION 'purge_store_data: only a deleted store is purged' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.order_erasure', 'on', true);
  UPDATE orders SET phone = '+00000000', contact_name = '—', contact_email = '', placed_ip = '0.0.0.0' WHERE store_id = p_store;
  PERFORM set_config('app.order_erasure', 'off', true);
  UPDATE order_addresses SET city = '—', line1 = '—', line2 = '', notes = '' WHERE store_id = p_store;
  DELETE FROM order_blocklist WHERE store_id = p_store;
  DELETE FROM order_phone_returns WHERE store_id = p_store;
  DELETE FROM order_tracking_failures WHERE store_id = p_store;
  DELETE FROM order_idempotency WHERE store_id = p_store;
  DELETE FROM form_submissions WHERE store_id = p_store;
  DELETE FROM build_attachments WHERE store_id = p_store;
  DELETE FROM media_objects WHERE store_id = p_store;
  UPDATE store_profile SET email = NULL, phone = NULL, whatsapp = NULL WHERE store_id = p_store;
  UPDATE order_settings SET whatsapp_number = '' WHERE store_id = p_store;
  UPDATE stores SET data_purged_at = p_at WHERE id = p_store;
END
$$;
REVOKE ALL ON FUNCTION purge_store_data(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_store_data(uuid, timestamptz) TO arabfy_app;
