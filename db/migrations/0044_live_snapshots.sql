-- m17 scale-out (spec 18.1, SCL-7): the live preview of a running build moves out of one process's memory into a
-- table, so the instance that builds and the instance that serves the preview need not be the same one.
-- Runs as arabfy_migrator. Backward-compatible by construction (spec section 6): one new table and one sequence.
--
-- One row per store: what its running job has pulled from the workshop (spec 11.8). It is NOT a theme version and never
-- reaches theme_versions. A row nobody touched for the time to live (60 s) is absent for every reader and is deleted by
-- the periodic sweep, so a worker that died leaves nothing behind.
--
--   job_id, token      the job that owns the entry, and the preview address token that shows it
--   for_versions       the versions a preview address may name and still be shown the entry
--   current_*          the newest pull: its id (the shape of a version id), its text files, its pictures
--   last_good_*        the newest pull that rendered; a pull that cannot render does not replace it
--   seq                from live_snapshot_seq, so it grows across every store and job: the merchant's page reloads when it moves
--   touched_at         the last write or "still working" of the job (the table's own clock, not a process's)
--
-- Files are a jsonb object path -> text. Pictures and fonts are a jsonb object path -> base64: the pull is capped
-- (2 MiB a file) and lives a minute, so a plain document read in one round trip is worth more than the 4/3 growth that a
-- bytea per path (a child table with its own policy, written on every pull) would save.
--
-- LOGGED on purpose: an UNLOGGED table is emptied by a crash and not copied to a replica, and the preview should survive both.
CREATE SEQUENCE live_snapshot_seq;

CREATE TABLE live_snapshots (
  store_id uuid PRIMARY KEY REFERENCES stores (id),
  job_id text NOT NULL,
  token text NOT NULL,
  for_versions text[] NOT NULL DEFAULT '{}',
  current_id uuid NOT NULL,
  current_files jsonb NOT NULL,
  current_binaries jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_good_id uuid,
  last_good_files jsonb,
  last_good_binaries jsonb,
  seq bigint NOT NULL,
  touched_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT live_snapshots_job_check CHECK (char_length(job_id) BETWEEN 1 AND 200),
  CONSTRAINT live_snapshots_token_check CHECK (char_length(token) BETWEEN 1 AND 100),
  CONSTRAINT live_snapshots_last_good_check CHECK ((last_good_id IS NULL) = (last_good_files IS NULL) AND (last_good_id IS NULL) = (last_good_binaries IS NULL))
);

-- The sweep reads what has gone quiet, across stores.
CREATE INDEX live_snapshots_touched_idx ON live_snapshots (touched_at);

ALTER TABLE live_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE live_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON live_snapshots
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The sweep finds the stores that have a dead entry through the platform role, then deletes each inside its own store.
CREATE POLICY platform_read ON live_snapshots FOR SELECT TO arabfy_platform
  USING (true);
REVOKE ALL ON live_snapshots, live_snapshot_seq FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE, DELETE ON live_snapshots TO arabfy_app;
GRANT SELECT ON live_snapshots TO arabfy_platform;
GRANT USAGE ON live_snapshot_seq TO arabfy_app;
