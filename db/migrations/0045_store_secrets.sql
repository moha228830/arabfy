-- m17 security (spec 13, 18.1, SEC-16): the credentials a merchant gives the platform for a payment or shipping
-- provider, kept sealed. Runs as arabfy_migrator. Backward-compatible by construction (spec section 6): one new table.
--
-- Only ciphertext is stored: AES-256-GCM, sealed by the program with a key from its environment, never from the
-- database (src/kernel/secrets). The envelope carries the id of its key, so rows sealed by an older key stay readable
-- while a rotation moves them, and it is bound to (store_id, name), so a row copied to another store does not open.
--
--   name       what the secret is for: 'payments_api_key', never the value
--   key_id     the id of the key that sealed the envelope, repeated here so a rotation finds the rows to move
--   envelope   `v1:<key id>:<iv>:<ciphertext and tag>`
CREATE TABLE store_secrets (
  store_id uuid NOT NULL REFERENCES stores (id),
  name text NOT NULL,
  key_id text NOT NULL,
  envelope text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, name),
  CONSTRAINT store_secrets_name_check CHECK (name ~ '^[a-z][a-z0-9_.-]{0,99}$'),
  CONSTRAINT store_secrets_key_id_check CHECK (key_id ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  CONSTRAINT store_secrets_envelope_check CHECK (envelope LIKE 'v1:' || key_id || ':%')
);

-- The rotation reads the rows not yet on the active key.
CREATE INDEX store_secrets_key_idx ON store_secrets (key_id);

ALTER TABLE store_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_secrets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON store_secrets
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The rotation finds the stores that have rows on an old key through the platform role, then moves each inside its store.
CREATE POLICY platform_read ON store_secrets FOR SELECT TO arabfy_platform
  USING (true);
REVOKE ALL ON store_secrets FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE, DELETE ON store_secrets TO arabfy_app;
-- Not the envelope: the platform role learns which store and name are on which key, never a value.
GRANT SELECT (store_id, name, key_id) ON store_secrets TO arabfy_platform;
