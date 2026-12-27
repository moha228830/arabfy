-- Spec 18.10 (m25 part A, RPT-13 to RPT-15): the background exports. Runs as arabfy_migrator. Adds only.
-- One row per export asked. At most one export of a store is waiting or being made (the partial unique index says it, whoever asks).

CREATE TABLE report_exports (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  kind text NOT NULL,
  lang text NOT NULL,
  from_day date,
  to_day date,
  by_period text NOT NULL DEFAULT 'day',
  status text NOT NULL DEFAULT 'queued',
  filename text NOT NULL DEFAULT '',
  -- The key of the file in the object store (<store id>/<sha256>); empty until made and after deletion.
  object_key text NOT NULL DEFAULT '',
  -- Signs the download link of this export; no secret of the program is needed.
  link_secret text NOT NULL,
  error_code text NOT NULL DEFAULT '',
  requested_by text NOT NULL,
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  expires_at timestamptz,
  PRIMARY KEY (store_id, id),
  CONSTRAINT report_exports_status_check CHECK (status IN ('queued', 'running', 'ready', 'failed', 'expired')),
  CONSTRAINT report_exports_text_check CHECK (lang IN ('ar', 'en') AND by_period IN ('day', 'week', 'month') AND char_length(kind) <= 40 AND char_length(link_secret) >= 32)
);
CREATE UNIQUE INDEX report_exports_one_at_a_time ON report_exports (store_id) WHERE status IN ('queued', 'running');
CREATE INDEX report_exports_list_idx ON report_exports (store_id, kind, created_at DESC);
CREATE INDEX report_exports_waiting_idx ON report_exports (created_at) WHERE status IN ('queued', 'running');
CREATE INDEX report_exports_expiry_idx ON report_exports (expires_at) WHERE status = 'ready';

ALTER TABLE report_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_exports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_exports USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON report_exports FOR SELECT TO arabfy_platform USING (true);
