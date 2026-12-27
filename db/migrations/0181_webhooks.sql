-- m26 part A (spec 18.12): webhook endpoints and their deliveries. Runs as arabfy_migrator. Adds only.
--
-- An endpoint's signing secret is in store_secrets (sealed, SEC-16), under `webhook.<id>` and, during a rotation,
-- `webhook.<id>.previous`. A delivery keeps the ids of what happened, never the body: the body is built when it is sent,
-- and nothing of the receiver's answer is kept but its status code.

CREATE TABLE webhook_endpoints (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  url text NOT NULL,
  topics text[] NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  disabled_reason text,
  disabled_count integer NOT NULL DEFAULT 0,
  consecutive_failures integer NOT NULL DEFAULT 0,
  previous_secret_expires_at timestamptz,
  -- A sender holds the endpoint until this instant; one sender at a time.
  busy_until timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT webhook_endpoints_url_check CHECK (char_length(url) BETWEEN 9 AND 500 AND url LIKE 'https://%'),
  CONSTRAINT webhook_endpoints_topics_check CHECK (cardinality(topics) BETWEEN 1 AND 30),
  CONSTRAINT webhook_endpoints_reason_check CHECK (disabled_reason IS NULL OR disabled_reason IN ('failures', 'owner'))
);

CREATE TABLE webhook_deliveries (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  endpoint_id uuid NOT NULL,
  event_id uuid NOT NULL,
  topic text NOT NULL,
  resource_id uuid,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  response_status integer,
  error_code text,
  duration_ms integer,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  last_attempt_at timestamptz,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, endpoint_id) REFERENCES webhook_endpoints (store_id, id) ON DELETE CASCADE,
  -- An event delivered twice by the outbox queues one delivery.
  CONSTRAINT webhook_deliveries_event_key UNIQUE (store_id, endpoint_id, event_id),
  CONSTRAINT webhook_deliveries_status_check CHECK (status IN ('pending', 'succeeded', 'failed', 'cancelled'))
);
CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX webhook_deliveries_log_idx ON webhook_deliveries (store_id, endpoint_id, created_at DESC, id DESC);
CREATE INDEX webhook_deliveries_age_idx ON webhook_deliveries (created_at);

ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON webhook_endpoints
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON webhook_endpoints FOR SELECT TO arabfy_platform USING (true);
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON webhook_deliveries
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON webhook_deliveries FOR SELECT TO arabfy_platform USING (true);
CREATE POLICY webhook_maintenance ON webhook_deliveries TO arabfy_migrator USING (true) WITH CHECK (true);

-- The worker enumerates, across stores, which endpoints have something due, and sees no more than that: never a url.
REVOKE ALL ON webhook_endpoints, webhook_deliveries FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE, DELETE ON webhook_endpoints, webhook_deliveries TO arabfy_app;
GRANT SELECT (store_id, id, enabled, busy_until) ON webhook_endpoints TO arabfy_platform;
GRANT SELECT (store_id, endpoint_id, status, next_attempt_at) ON webhook_deliveries TO arabfy_platform;

-- The log is kept 30 days, whatever the store; one function removes what is older across stores.
CREATE FUNCTION webhook_sweep(p_before timestamptz) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  removed integer;
BEGIN
  DELETE FROM public.webhook_deliveries WHERE created_at < p_before AND created_at < now() - interval '29 days';
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END
$$;
REVOKE ALL ON FUNCTION webhook_sweep(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION webhook_sweep(timestamptz) TO arabfy_app;

-- A purged store (SEC-12) keeps no key, no endpoint and no signing secret.
CREATE FUNCTION m26_purge_developers() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.data_purged_at IS NOT NULL AND OLD.data_purged_at IS NULL THEN
    PERFORM set_config('app.store_id', NEW.id::text, true);
    DELETE FROM api_keys WHERE store_id = NEW.id;
    DELETE FROM webhook_endpoints WHERE store_id = NEW.id;
    DELETE FROM store_secrets WHERE store_id = NEW.id AND name LIKE 'webhook.%';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION m26_purge_developers() FROM PUBLIC;
CREATE TRIGGER m26_purge_developers AFTER UPDATE OF data_purged_at ON stores FOR EACH ROW EXECUTE FUNCTION m26_purge_developers();
