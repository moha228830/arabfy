-- m26 part A (spec 18.12): API keys, and `api_key` as a kind of actor in the audit log and the theme history. Runs as
-- arabfy_migrator. Backward-compatible by construction: two checks only admit one more kind, and one new table; code before
-- this migration never writes the new kind.
--
-- A key is kept as its public id and sha256 of its whole token, never the token. The public id is unique across stores: it
-- is how a request's key is found before its store is known, through the platform role, which reads this table and no other
-- column of it matters to anyone (the hash of 256 random bits tells nothing).

ALTER TABLE audit_log DROP CONSTRAINT audit_log_actor_kind_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_actor_kind_check
  CHECK (actor_kind IS NULL OR actor_kind IN ('owner', 'staff', 'ai_job', 'platform_admin', 'app', 'account', 'worker', 'api_key'));

ALTER TABLE theme_versions DROP CONSTRAINT theme_versions_actor_kind_check;
ALTER TABLE theme_versions ADD CONSTRAINT theme_versions_actor_kind_check
  CHECK (actor_kind IN ('owner', 'staff', 'ai_job', 'platform_admin', 'app', 'system', 'api_key'));

CREATE TABLE api_keys (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  public_id text NOT NULL,
  token_hash bytea NOT NULL,
  name text NOT NULL,
  scopes text[] NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  PRIMARY KEY (store_id, id),
  CONSTRAINT api_keys_public_id_key UNIQUE (public_id),
  CONSTRAINT api_keys_public_id_check CHECK (public_id ~ '^[0-9a-f]{16}$'),
  CONSTRAINT api_keys_hash_check CHECK (octet_length(token_hash) = 32),
  CONSTRAINT api_keys_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
  CONSTRAINT api_keys_scopes_check CHECK (cardinality(scopes) BETWEEN 1 AND 40)
);

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON api_keys
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON api_keys FOR SELECT TO arabfy_platform USING (true);
REVOKE ALL ON api_keys FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, DELETE ON api_keys TO arabfy_app;
-- A key is never rewritten into another: only its revocation and its last use move.
GRANT UPDATE (revoked_at, last_used_at) ON api_keys TO arabfy_app;
GRANT SELECT ON api_keys TO arabfy_platform;
