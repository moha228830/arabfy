-- m17 scale-out (spec 18.1, SCL-16): the answers of requests that changed something and carried an `Idempotency-Key`, so
-- the same request sent twice runs once and gets the same answer, and the same key with another body is refused.
-- Runs as arabfy_migrator. Backward-compatible by construction (spec section 6): one new table.
--
-- One row per (store, who, key). A request of a store's route is kept under that store (row level security like every
-- tenant table); a request with no store (an account's, an admin's, a visitor's) is kept under the all-zero scope, as the
-- other platform tables the app role writes are. `caller` is who asked (an actor or an account id, or a hash of the address,
-- or for a store's pages of the host, the cookies and the address), so one caller's key can never replay another's answer.
--
--   fingerprint   hash of method, route and path, query and body: what "the same request" means
--   status        null while the first request still runs (the claim); its HTTP status once it has answered
--   body          the answer, kept as sent, with its content type and, for a redirect, its location (never a cookie)
--   expires_at    24 hours after the claim; a periodic job deletes what has expired
CREATE TABLE idempotency_keys (
  store_id uuid NOT NULL,
  caller text NOT NULL,
  key text NOT NULL,
  fingerprint text NOT NULL,
  status integer,
  content_type text,
  location text,
  body bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, caller, key),
  CONSTRAINT idempotency_keys_key_check CHECK (char_length(key) BETWEEN 1 AND 255),
  CONSTRAINT idempotency_keys_caller_check CHECK (char_length(caller) BETWEEN 1 AND 200),
  CONSTRAINT idempotency_keys_status_check CHECK (status IS NULL OR status BETWEEN 100 AND 599),
  CONSTRAINT idempotency_keys_answer_check CHECK ((status IS NULL) = (body IS NULL))
);

-- The sweep reads what has expired, across stores.
CREATE INDEX idempotency_keys_expiry_idx ON idempotency_keys (expires_at);

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON idempotency_keys
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The sweep finds the scopes that have an expired row through the platform role, then deletes inside each.
CREATE POLICY platform_read ON idempotency_keys FOR SELECT TO arabfy_platform
  USING (true);
REVOKE ALL ON idempotency_keys FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_keys TO arabfy_app;
GRANT SELECT (store_id, expires_at) ON idempotency_keys TO arabfy_platform;
