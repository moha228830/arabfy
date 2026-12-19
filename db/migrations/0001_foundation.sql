-- m0 foundation: default privileges, the stores platform table, resolve_store,
-- and the append-only audit log. Runs as arabfy_migrator, which owns what it
-- creates. Backward-compatible by construction (spec section 6).

-- Every table the migrator creates from now on is usable by the application
-- role and readable by the platform role. Reading a tenant table as the
-- platform role still returns nothing until that table has an explicit
-- platform policy (FORCE ROW LEVEL SECURITY applies to the platform role too).
-- The render role gets nothing by default: it is granted public views one by one.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO arabfy_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO arabfy_platform;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO arabfy_app;
-- Functions are executable by PUBLIC unless said otherwise; say otherwise.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- The runner's own bookkeeping table is nobody else's business.
REVOKE ALL ON schema_migrations FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;

-- ---------------------------------------------------------------------------
-- stores: a platform table. It has no store_id and no RLS; the application
-- role cannot even list it. Hosts are turned into ids by resolve_store.
-- ---------------------------------------------------------------------------
CREATE TABLE stores (
  id uuid PRIMARY KEY,
  subdomain text NOT NULL,
  status text NOT NULL DEFAULT 'pending_review',
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Set when status becomes 'deleted'; the subdomain stays reserved for 90 days after.
  deleted_at timestamptz,
  CONSTRAINT stores_subdomain_key UNIQUE (subdomain),
  -- 3 to 40 chars of a-z, 0-9 and '-', not starting or ending with '-', no '--' (spec section 8).
  CONSTRAINT stores_subdomain_format CHECK (
    subdomain ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' AND position('--' IN subdomain) = 0
  ),
  CONSTRAINT stores_status_check CHECK (
    status IN ('pending_review', 'active', 'suspended', 'closed', 'deleted')
  ),
  CONSTRAINT stores_deleted_at_check CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
);

REVOKE ALL ON stores FROM arabfy_app, arabfy_render;

-- Host -> store id and status, nothing else (spec section 7.1). Takes a full host
-- or a bare subdomain; only the first label counts and a port is ignored. The
-- application splits a preview address ("token--name") before calling.
CREATE FUNCTION resolve_store(host text)
RETURNS TABLE (id uuid, status text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT s.id, s.status
  FROM public.stores AS s
  WHERE s.subdomain = split_part(split_part(lower(host), ':', 1), '.', 1)
$$;

REVOKE ALL ON FUNCTION resolve_store(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_store(text) TO arabfy_app, arabfy_platform;

-- ---------------------------------------------------------------------------
-- audit_log: append only. The application role may SELECT and INSERT and has
-- no UPDATE, DELETE or TRUNCATE. Rows hold ids, never personal data.
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  actor_id uuid,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id)
);

CREATE INDEX audit_log_store_created_idx ON audit_log (store_id, created_at);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_select ON audit_log FOR SELECT
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_insert ON audit_log FOR INSERT
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON audit_log FOR SELECT TO arabfy_platform
  USING (true);

REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM arabfy_app, arabfy_platform;
