-- m8 operations: the state of the platform's own alerts (spec 18). Runs as arabfy_migrator.
-- Backward-compatible by construction (spec section 6): one new table, nothing renamed or dropped.
--
-- platform_alerts holds ONE row per alert, whatever the stores: whether it is firing now, since when, and
-- the last value measured. The alert is raised and cleared by the same transaction that writes its outbox
-- event, and only by a compare-then-swap on `firing`, so a second copy of the program beside the first
-- raises it once per crossing (an alert is "once per crossing, cleared when it recovers").
--
--   key           which alert ('build_success' is the build success rate of spec 18, BLD-13)
--   firing        true from the crossing below the threshold until the recovery
--   version       counts the changes of `firing`: it is the entity version of the alert's events
--   value_permille the last measured value in thousandths (950 = 95.0%), NULL before the first measure
--   sample        how many jobs the last measure was computed from
-- No store_id on purpose, as funnel_events: the alert is about the platform. The application role writes it
-- (the background timer); the admin's health read goes through the platform role.
CREATE TABLE platform_alerts (
  key text PRIMARY KEY,
  alert_id uuid NOT NULL,
  firing boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 0,
  value_permille integer,
  sample integer NOT NULL DEFAULT 0,
  since timestamptz,
  checked_at timestamptz NOT NULL,
  CONSTRAINT platform_alerts_key_check CHECK (key ~ '^[a-z][a-z0-9_]*$'),
  CONSTRAINT platform_alerts_version_check CHECK (version >= 0),
  CONSTRAINT platform_alerts_value_check CHECK (value_permille IS NULL OR value_permille BETWEEN 0 AND 1000),
  CONSTRAINT platform_alerts_sample_check CHECK (sample >= 0),
  CONSTRAINT platform_alerts_firing_check CHECK (NOT firing OR since IS NOT NULL)
);

GRANT SELECT, INSERT ON platform_alerts TO arabfy_app;
GRANT UPDATE (firing, version, value_permille, sample, since, checked_at) ON platform_alerts TO arabfy_app;
GRANT SELECT ON platform_alerts TO arabfy_platform;

-- What the build success check reads every minute: the newest finished jobs that reached the model.
CREATE INDEX build_jobs_outcome_idx ON build_jobs (state_since DESC, id DESC)
  WHERE state IN ('succeeded', 'failed', 'timed_out') AND model_requests > 0;
