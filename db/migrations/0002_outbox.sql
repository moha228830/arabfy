-- m0 events: the outbox (spec section 15) and the per-consumer processed marks.
-- Runs as arabfy_migrator. Backward-compatible by construction (spec section 6).
--
-- An event is written in the SAME transaction as the change it announces, with
-- the id of that transaction (writer_xid). The reader takes only rows whose
-- writer is older than the oldest running transaction, pg_snapshot_xmin of its
-- snapshot, because ids commit out of order. Rows hold ids and an entity
-- version, never personal data (EVT-2).

CREATE TABLE outbox_events (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  -- 'order.created', 'inventory.low': lowercase words joined by dots.
  type text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  entity_version integer NOT NULL,
  -- Flat object of ids and enum-like tokens only; the application validates it.
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The writer's transaction id; xid8 does not wrap around.
  writer_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- An error code, never a message: messages can carry personal data.
  last_error text,
  dead_at timestamptz,
  done_at timestamptz,
  PRIMARY KEY (store_id, id),
  CONSTRAINT outbox_events_type_check CHECK (type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  CONSTRAINT outbox_events_version_check CHECK (entity_version >= 1),
  CONSTRAINT outbox_events_attempts_check CHECK (attempts >= 0),
  CONSTRAINT outbox_events_payload_object CHECK (jsonb_typeof(payload) = 'object'),
  -- Backstop for a writer that skips appendEvent: no personal-data key at the top level.
  CONSTRAINT outbox_events_payload_no_pii_keys CHECK (
    NOT (payload ?| ARRAY['name', 'phone', 'mobile', 'email', 'address', 'note', 'message', 'text', 'comment'])
  ),
  CONSTRAINT outbox_events_done_or_dead CHECK (done_at IS NULL OR dead_at IS NULL)
);

-- The reader's index: what is still to be delivered, oldest writer first. It
-- spans stores on purpose; the worker enumerates with the platform role.
CREATE INDEX outbox_events_pending_idx ON outbox_events (writer_xid, id)
  WHERE done_at IS NULL AND dead_at IS NULL;
CREATE INDEX outbox_events_dead_idx ON outbox_events (store_id, dead_at)
  WHERE dead_at IS NOT NULL;
CREATE INDEX outbox_events_entity_idx ON outbox_events (store_id, entity_type, entity_id, entity_version);

ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_select ON outbox_events FOR SELECT
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_insert ON outbox_events FOR INSERT
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_update ON outbox_events FOR UPDATE
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON outbox_events FOR SELECT TO arabfy_platform
  USING (true);

-- An event never changes after it is written: only its delivery state moves.
-- No DELETE or TRUNCATE for the application role; retention is a platform job.
REVOKE UPDATE, DELETE, TRUNCATE ON outbox_events FROM arabfy_app;
GRANT UPDATE (attempts, next_attempt_at, last_error, dead_at, done_at) ON outbox_events TO arabfy_app;
REVOKE DELETE, TRUNCATE ON outbox_events FROM arabfy_platform;

-- One row per (consumer, event): the consumer's dedupe mark. It also remembers
-- the entity and its version so a consumer can ignore a version older than the
-- newest it handled (spec section 15).
CREATE TABLE outbox_processed (
  store_id uuid NOT NULL REFERENCES stores (id),
  consumer text NOT NULL,
  event_id uuid NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  entity_version integer NOT NULL,
  -- 'handled' ran the consumer; 'stale' skipped it for an older entity version.
  outcome text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, consumer, event_id),
  FOREIGN KEY (store_id, event_id) REFERENCES outbox_events (store_id, id),
  CONSTRAINT outbox_processed_consumer_check CHECK (consumer ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  CONSTRAINT outbox_processed_outcome_check CHECK (outcome IN ('handled', 'stale'))
);

CREATE INDEX outbox_processed_entity_idx
  ON outbox_processed (store_id, consumer, entity_type, entity_id, entity_version)
  WHERE outcome = 'handled';

ALTER TABLE outbox_processed ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_processed FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_select ON outbox_processed FOR SELECT
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_insert ON outbox_processed FOR INSERT
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON outbox_processed FOR SELECT TO arabfy_platform
  USING (true);

-- Marks are append only, like the audit log.
REVOKE UPDATE, DELETE, TRUNCATE ON outbox_processed FROM arabfy_app, arabfy_platform;
