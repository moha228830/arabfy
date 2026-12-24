-- Cluster-level setup, run by the database superuser against the database that
-- will hold the application (spec section 7.1). Safe to run any number of
-- times, and safe to run from several sessions at once.
--
-- Roles are global in a Postgres cluster; the schema and database privileges
-- below belong to the database this script runs in. A database cloned from a
-- template that already went through this script inherits them.
--
--   arabfy_migrator  owns every table; used by the migration runner only
--   arabfy_app       every use case; owns nothing, never bypasses RLS
--   arabfy_platform  enumeration of stores/work; reads through explicit policies
--   arabfy_render    theme rendering threads; reads public views only
--
-- None of them is a superuser, none has BYPASSRLS, none inherits anything.
-- Passwords are not set here: local development uses trust authentication and
-- deployments set them out of band.

BEGIN;

-- Serialise concurrent bootstraps: concurrent CREATE ROLE fails otherwise.
SELECT pg_advisory_xact_lock(727001);

DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['arabfy_migrator', 'arabfy_app', 'arabfy_platform', 'arabfy_render']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('CREATE ROLE %I', role_name);
    END IF;
    -- Re-assert the attributes every time, so a role changed by hand is repaired.
    EXECUTE format(
      'ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT',
      role_name
    );
  END LOOP;
END
$$;

-- The time limits of each role (spec 18.1, SCL-12). They are settings of the role, not of the connection, so they hold
-- on a connection a pooler opened (PgBouncer rejects startup parameters). A server connection logs in as its role,
-- and the role's settings apply to it whoever asked for it.
ALTER ROLE arabfy_app SET statement_timeout = '5s';
ALTER ROLE arabfy_app SET lock_timeout = '2s';
ALTER ROLE arabfy_app SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE arabfy_platform SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE arabfy_render SET statement_timeout = '2s';
ALTER ROLE arabfy_render SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE arabfy_migrator SET lock_timeout = '3s';

-- Nobody gets anything by default: only the four roles may connect, and the
-- public schema stops being a free-for-all.
DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format(
    'GRANT CONNECT ON DATABASE %I TO arabfy_migrator, arabfy_app, arabfy_platform, arabfy_render',
    current_database()
  );
END
$$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO arabfy_migrator;
GRANT USAGE ON SCHEMA public TO arabfy_app, arabfy_platform, arabfy_render;

-- Trigram search of the catalog (spec 9.3). The migrator may not create
-- extensions, so the superuser that runs this script does. Where the extension
-- is not installed in the server the catalog still works (a scan instead of an
-- index), and the migration that wants it simply skips its indexes.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION
  WHEN undefined_file OR insufficient_privilege THEN
    RAISE NOTICE 'pg_trgm is not available: the catalog search will scan instead of using an index';
END
$$;

COMMIT;
