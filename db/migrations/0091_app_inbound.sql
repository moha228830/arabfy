-- Spec 18.4 (m20): the one entry for notifications from an outside party. Runs as arabfy_migrator. Backward-compatible by
-- construction (spec section 6): one new table.
--
-- The entry checks the signature and the age of the notification, writes ONE row here and answers at once; a worker does the
-- work later. (store, app, event_key) is unique: the same notification twice finds the row and changes nothing. The row keeps
-- what the app read out of the notification (the event, as JSON), never the raw body, the headers or a signature.
--
--   status          pending -> done | failed; a pending row is claimed by moving next_attempt_at forward, so a crashed worker's
--                   row comes back after the wait and two workers do not take it together
--   attempts        how many times a worker took it; the eighth failure ends it as `failed` and writes a line in the activity log
CREATE TABLE app_inbound (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  app_id text NOT NULL,
  kind text NOT NULL,
  event_key text NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  processed_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, id),
  CONSTRAINT app_inbound_once UNIQUE (store_id, app_id, event_key),
  CONSTRAINT app_inbound_status_check CHECK (status IN ('pending', 'done', 'failed')),
  CONSTRAINT app_inbound_payload_check CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT app_inbound_key_check CHECK (char_length(event_key) BETWEEN 1 AND 200),
  CONSTRAINT app_inbound_error_check CHECK (char_length(last_error) <= 200),
  CONSTRAINT app_inbound_done_check CHECK ((status = 'pending') = (processed_at IS NULL))
);

CREATE INDEX app_inbound_due_idx ON app_inbound (next_attempt_at) WHERE status = 'pending';

ALTER TABLE app_inbound ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_inbound FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app_inbound
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON app_inbound FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON app_inbound TO arabfy_app;
-- The worker sees, across stores, which rows are due and nothing more.
GRANT SELECT (store_id, id, status, next_attempt_at) ON app_inbound TO arabfy_platform;
CREATE POLICY platform_read ON app_inbound FOR SELECT TO arabfy_platform USING (status = 'pending');
