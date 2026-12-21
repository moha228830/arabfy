-- m9 staff, bulk work and the plan page. Runs as arabfy_migrator, backward-compatible (spec 6): it adds one
-- tenant table and loosens one platform table; nothing is dropped.
--
-- store_invites: a staff invitation by e-mail (spec 3). The owner names an address and the permission
-- groups; the person gets a link that holds a random token. Only the SHA-256 of the token is stored, so a
-- copy of the table cannot be turned into a way in. An invitation is spent once (accepted_at), can be
-- revoked, and lapses at expires_at. It is a tenant table; the platform role reads it so that the link,
-- which names no store, can be resolved to the store it belongs to (the same way a member is found).

CREATE TABLE store_invites (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  email text NOT NULL,
  staff_groups text[] NOT NULL DEFAULT '{}',
  token_hash text NOT NULL,
  invited_by uuid NOT NULL REFERENCES accounts (id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES accounts (id),
  revoked_at timestamptz,
  PRIMARY KEY (store_id, id),
  CONSTRAINT store_invites_email_check CHECK (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254),
  CONSTRAINT store_invites_groups_check CHECK (
    staff_groups <@ ARRAY['catalog', 'orders', 'content', 'theme', 'settings']::text[]
    AND store_groups_distinct(staff_groups)
  ),
  CONSTRAINT store_invites_token_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT store_invites_expiry_check CHECK (expires_at > created_at),
  -- Spent or revoked, never both; an accepted invitation names who accepted it.
  CONSTRAINT store_invites_final_check CHECK (
    (accepted_at IS NULL) = (accepted_by IS NULL) AND NOT (accepted_at IS NOT NULL AND revoked_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX store_invites_token_key ON store_invites (token_hash);
-- One open invitation per address in a store: a second one is a resend, which the owner does by revoking.
CREATE UNIQUE INDEX store_invites_open_key ON store_invites (store_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL;

ALTER TABLE store_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_invites FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON store_invites
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON store_invites FOR SELECT TO arabfy_platform
  USING (true);

-- A row is never deleted; only spending or revoking it changes it.
REVOKE DELETE, TRUNCATE ON store_invites FROM arabfy_app;
REVOKE UPDATE ON store_invites FROM arabfy_app;
GRANT UPDATE (accepted_at, accepted_by, revoked_at) ON store_invites TO arabfy_app;

-- ---------------------------------------------------------------------------
-- The merchant's request for a better plan reuses the platform's request queue, so the admin console
-- already lists it. A request of this kind has no phone (the account's address is in the text), and an
-- account has at most one that is not closed.
-- ---------------------------------------------------------------------------
ALTER TABLE service_requests DROP CONSTRAINT service_requests_kind_check;
ALTER TABLE service_requests ADD CONSTRAINT service_requests_kind_check
  CHECK (kind IN ('quote', 'support', 'publish-app', 'private-server', 'consultation', 'build', 'plan-upgrade'));
ALTER TABLE service_requests ALTER COLUMN phone DROP NOT NULL;
ALTER TABLE service_requests ADD CONSTRAINT service_requests_phone_kind_check CHECK (phone IS NOT NULL OR kind = 'plan-upgrade');
CREATE UNIQUE INDEX service_requests_upgrade_open_key ON service_requests (account_id)
  WHERE kind = 'plan-upgrade' AND status <> 'closed';
