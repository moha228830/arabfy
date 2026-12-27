-- m26 part B (spec 18.13): roles a merchant defines, the store's own rule that its
-- members use two-step sign-in, and the read scope of the activity log. Runs as
-- arabfy_migrator, expand-only.
--
-- A role is a name and a set of scopes from the one vocabulary. The owner's areas
-- never go into a role: `read_staff` and `write_staff` (members, store closing,
-- plan, API keys) and `write_payments` (payment methods and connected apps). The
-- application refuses them; the check below refuses them again.

CREATE TABLE store_roles (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  name text NOT NULL,
  scopes text[] NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT store_roles_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 40),
  CONSTRAINT store_roles_scopes_check CHECK (
    cardinality(scopes) BETWEEN 1 AND 40
    AND NOT (scopes && ARRAY['read_staff', 'write_staff', 'write_payments']::text[])
  )
);

CREATE UNIQUE INDEX store_roles_name_key ON store_roles (store_id, lower(name));

ALTER TABLE store_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON store_roles
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The edge asks what an account holds here before it has opened the store.
CREATE POLICY platform_read ON store_roles FOR SELECT TO arabfy_platform
  USING (true);

-- Which custom roles a member holds. A member who leaves takes the links along;
-- a role somebody holds cannot be deleted.
CREATE TABLE store_member_roles (
  store_id uuid NOT NULL,
  account_id uuid NOT NULL,
  role_id uuid NOT NULL,
  PRIMARY KEY (store_id, account_id, role_id),
  FOREIGN KEY (store_id, account_id) REFERENCES store_members (store_id, account_id) ON DELETE CASCADE,
  FOREIGN KEY (store_id, role_id) REFERENCES store_roles (store_id, id)
);

CREATE INDEX store_member_roles_role_idx ON store_member_roles (store_id, role_id);

ALTER TABLE store_member_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_member_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON store_member_roles
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON store_member_roles FOR SELECT TO arabfy_platform
  USING (true);

-- An invitation names custom roles the same way it names groups. Kept in the row (not a link table) because a spent
-- invitation must not stop a role from being deleted; acceptance keeps only the roles that still exist.
ALTER TABLE store_invites ADD COLUMN role_ids uuid[] NOT NULL DEFAULT '{}';

-- The owner's rule for the whole store (spec 18.13). No row means not required.
CREATE TABLE store_security (
  store_id uuid PRIMARY KEY REFERENCES stores (id),
  require_mfa boolean NOT NULL,
  updated_at timestamptz NOT NULL
);

ALTER TABLE store_security ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_security FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON store_security
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON store_security FOR SELECT TO arabfy_platform
  USING (true);
