-- m6 studio: the files a merchant attaches to a request (spec 12.1, 12.5), and the model
-- tier a store chose (spec 13.3). Runs as arabfy_migrator, backward-compatible: it adds two
-- tables and one function and touches no existing one.
--
-- build_attachments: a file waits here, per store, with job_id NULL until a request takes it;
-- then job_id is the job that may read it (the read_upload tool lists a job's own files, no
-- other job's and no other store's). The bytes are kept in the row, capped at 6 MiB (the
-- page's upload ceiling, as service_uploads): the media module's blob store is public images
-- and fonts by hash, a different thing. media_type is what the bytes are, found by the
-- application from the first bytes, never the name; the database admits only the types the
-- upload rules let in. created_by is the account that attached the file (no foreign key, like
-- build_jobs.account_id). Time is given by the application's clock, never by now().
--
-- A file that was never taken is garbage after a day: build_attachments_sweep removes the
-- current store's. It is a function for the store's own transaction (row level security
-- applies to it) and nothing schedules it yet.
--
-- store_build_settings: one row per store; today only the tier the store picked.

CREATE TABLE build_attachments (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  job_id uuid,
  file_name text NOT NULL,
  media_type text NOT NULL,
  byte_size integer NOT NULL,
  bytes bytea NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, job_id) REFERENCES build_jobs (store_id, id) ON DELETE SET NULL (job_id),
  CONSTRAINT build_attachments_name_check CHECK (char_length(file_name) BETWEEN 1 AND 120),
  CONSTRAINT build_attachments_type_check CHECK (media_type IN (
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain', 'text/csv',
    'image/png', 'image/jpeg', 'image/webp', 'image/gif'
  )),
  CONSTRAINT build_attachments_size_check CHECK (byte_size BETWEEN 1 AND 6291456 AND byte_size = octet_length(bytes))
);

-- The shelf (what waits) and a job's files, in the order they were attached (ids are UUIDv7).
CREATE INDEX build_attachments_shelf_idx ON build_attachments (store_id, id) WHERE job_id IS NULL;
CREATE INDEX build_attachments_job_idx ON build_attachments (store_id, job_id, id) WHERE job_id IS NOT NULL;

ALTER TABLE build_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE build_attachments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON build_attachments
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- Only the job a file goes to ever changes; the platform role reads the metadata, never the bytes.
REVOKE UPDATE, TRUNCATE ON build_attachments FROM arabfy_app;
GRANT UPDATE (job_id) ON build_attachments TO arabfy_app;
REVOKE SELECT ON build_attachments FROM arabfy_platform;

CREATE FUNCTION build_attachments_sweep(cutoff timestamptz) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  removed integer;
BEGIN
  DELETE FROM build_attachments WHERE job_id IS NULL AND created_at < cutoff;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END
$$;
REVOKE ALL ON FUNCTION build_attachments_sweep(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION build_attachments_sweep(timestamptz) TO arabfy_app;

CREATE TABLE store_build_settings (
  store_id uuid PRIMARY KEY REFERENCES stores (id),
  tier_id text NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT store_build_settings_tier_check CHECK (tier_id ~ '^[a-z0-9][a-z0-9_-]{0,39}$')
);

ALTER TABLE store_build_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_build_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON store_build_settings
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE DELETE, TRUNCATE ON store_build_settings FROM arabfy_app;
