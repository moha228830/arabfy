-- m2 studio: the build job, its events, its checks and its tokens (spec 12.2,
-- 12.6). Runs as arabfy_migrator. Backward-compatible by construction (spec 6).
--
-- The rules of spec 12.2 live HERE, in the database, so no code path can get
-- around them: the transition table (BLD-2), "done" only with a passing check
-- for every checker the job needs (BLD-3), one active job per store, the
-- counters, and the revocation of a job's tokens together with its end.
--
-- Time: every timestamp a job carries is given by the application from its
-- injected clock, never by now(). The trigger below only compares and adds
-- those values, so a test that moves the clock moves everything with it.

-- ---------------------------------------------------------------------------
-- The table of spec 12.2 (it mirrors TRANSITIONS in
-- src/modules/studio/domain/job.ts), with recovery as a leased state to itself.
-- ---------------------------------------------------------------------------
CREATE FUNCTION build_job_transition_allowed(from_state text, to_state text, reason text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM (VALUES
      ('queued', 'running', 'claimed'),
      ('queued', 'cancelled', 'cancelled_by_user'),
      ('queued', 'timed_out', 'timed_out'),
      ('running', 'running', 'recovered'),
      ('running', 'waiting_answer', 'asked'),
      ('running', 'gating', 'engine_done'),
      ('running', 'failed', 'fatal'),
      ('running', 'cancelled', 'cancelled_by_user'),
      ('running', 'timed_out', 'timed_out'),
      ('waiting_answer', 'running', 'answered'),
      ('waiting_answer', 'cancelled', 'cancelled_by_user'),
      ('waiting_answer', 'cancelled', 'answer_timeout'),
      ('waiting_answer', 'timed_out', 'timed_out'),
      ('gating', 'gating', 'recovered'),
      ('gating', 'succeeded', 'gate_passed'),
      ('gating', 'repairing', 'gate_failed_repairable'),
      ('gating', 'failed', 'gate_failed_final'),
      ('gating', 'failed', 'fatal'),
      ('gating', 'cancelled', 'cancelled_by_user'),
      ('gating', 'timed_out', 'timed_out'),
      ('repairing', 'repairing', 'recovered'),
      ('repairing', 'gating', 'engine_done'),
      ('repairing', 'failed', 'fatal'),
      ('repairing', 'cancelled', 'cancelled_by_user'),
      ('repairing', 'timed_out', 'timed_out')
    ) AS t (from_state, to_state, reason)
    WHERE t.from_state = $1 AND t.to_state = $2 AND t.reason = $3
  )
$$;

GRANT EXECUTE ON FUNCTION build_job_transition_allowed(text, text, text) TO arabfy_app;

-- ---------------------------------------------------------------------------
-- build_jobs. No foreign key on account_id until accounts exist (m3).
-- ---------------------------------------------------------------------------
CREATE TABLE build_jobs (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  kind text NOT NULL,
  state text NOT NULL DEFAULT 'queued',
  request text NOT NULL,
  -- Why a job failed (a typed reason, never raw text); 'busy' for a queued time-out.
  failure_reason text,
  -- The reason of the latest transition; the trigger checks it against the table.
  last_reason text,
  -- Recoveries done so far (a lost lease puts the job back in its state).
  attempt integer NOT NULL DEFAULT 0,
  repair_count integer NOT NULL DEFAULT 0,
  model_requests integer NOT NULL DEFAULT 0,
  theme_changed boolean NOT NULL DEFAULT false,
  data_changed boolean NOT NULL DEFAULT false,
  base_theme_version_id uuid,
  -- Set only by the move to succeeded; the one version the job offers for publishing.
  result_theme_version_id uuid,
  -- The worker that holds the lease, and its last heartbeat. A leased state with
  -- no owner is waiting for a worker (after a recovery, or after an answer).
  lease_owner text,
  heartbeat_at timestamptz,
  created_at timestamptz NOT NULL,
  -- When the job entered its current state; queued time and waiting time count from here.
  state_since timestamptz NOT NULL,
  -- Work time (running, gating, repairing) used before the current stretch, in ms,
  -- and when the current stretch began. Both are kept by the trigger.
  work_ms bigint NOT NULL DEFAULT 0,
  work_started_at timestamptz,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, base_theme_version_id) REFERENCES theme_versions (store_id, id) ON DELETE SET NULL (base_theme_version_id),
  FOREIGN KEY (store_id, result_theme_version_id) REFERENCES theme_versions (store_id, id) ON DELETE SET NULL (result_theme_version_id),
  CONSTRAINT build_jobs_kind_check CHECK (kind IN ('build', 'edit', 'import')),
  CONSTRAINT build_jobs_state_check CHECK (
    state IN ('queued', 'running', 'waiting_answer', 'gating', 'repairing', 'succeeded', 'failed', 'cancelled', 'timed_out')
  ),
  CONSTRAINT build_jobs_request_check CHECK (char_length(request) BETWEEN 1 AND 20000),
  CONSTRAINT build_jobs_failure_reason_check CHECK (
    failure_reason IS NULL OR failure_reason IN (
      'provider_unavailable', 'budget_exhausted', 'design_rejected', 'nothing_changed',
      'recoveries_exhausted', 'engine_error', 'busy'
    )
  ),
  CONSTRAINT build_jobs_last_reason_check CHECK (
    last_reason IS NULL OR last_reason IN (
      'claimed', 'asked', 'answered', 'engine_done', 'gate_passed', 'gate_failed_repairable',
      'gate_failed_final', 'cancelled_by_user', 'answer_timeout', 'timed_out', 'fatal', 'recovered'
    )
  ),
  CONSTRAINT build_jobs_counters_check CHECK (
    attempt BETWEEN 0 AND 2 AND repair_count BETWEEN 0 AND 2 AND model_requests BETWEEN 0 AND 150 AND work_ms >= 0
  ),
  CONSTRAINT build_jobs_time_check CHECK (state_since >= created_at),
  -- failed always says why; only a queued time-out may carry a reason ('busy').
  CONSTRAINT build_jobs_failure_state_check CHECK (
    CASE state
      WHEN 'failed' THEN failure_reason IS NOT NULL
      WHEN 'timed_out' THEN failure_reason IS NULL OR failure_reason = 'busy'
      ELSE failure_reason IS NULL
    END
  ),
  -- A job is queued only before its first move, and every move leaves its reason.
  CONSTRAINT build_jobs_last_reason_state_check CHECK ((state = 'queued') = (last_reason IS NULL)),
  CONSTRAINT build_jobs_lease_check CHECK (
    (lease_owner IS NULL) = (heartbeat_at IS NULL)
    AND (lease_owner IS NULL OR state IN ('running', 'gating', 'repairing'))
  ),
  CONSTRAINT build_jobs_work_check CHECK ((state IN ('running', 'gating', 'repairing')) = (work_started_at IS NOT NULL)),
  CONSTRAINT build_jobs_result_check CHECK (result_theme_version_id IS NULL OR (state = 'succeeded' AND theme_changed))
);

-- BLD rule 2: at most one active job per store.
CREATE UNIQUE INDEX build_jobs_one_active_idx ON build_jobs (store_id)
  WHERE state IN ('queued', 'running', 'waiting_answer', 'gating', 'repairing');
-- What the workers scan: every active job of every store, oldest first.
CREATE INDEX build_jobs_active_scan_idx ON build_jobs (created_at)
  WHERE state IN ('queued', 'running', 'waiting_answer', 'gating', 'repairing');
CREATE INDEX build_jobs_store_created_idx ON build_jobs (store_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- job_events: the numbered stream the progress screen is computed from (rule 7).
-- ---------------------------------------------------------------------------
CREATE TABLE job_events (
  store_id uuid NOT NULL REFERENCES stores (id),
  job_id uuid NOT NULL,
  -- 1, 2, 3 ... per job; given by the trigger, never by the caller.
  seq integer NOT NULL,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, job_id, seq),
  FOREIGN KEY (store_id, job_id) REFERENCES build_jobs (store_id, id) ON DELETE CASCADE,
  CONSTRAINT job_events_kind_check CHECK (kind IN ('step', 'question', 'answer', 'gate_result', 'state')),
  CONSTRAINT job_events_payload_check CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 65536)
);

-- ---------------------------------------------------------------------------
-- job_checks: what each checker said, per gating round (BLD-3).
-- ---------------------------------------------------------------------------
CREATE TABLE job_checks (
  store_id uuid NOT NULL REFERENCES stores (id),
  job_id uuid NOT NULL,
  id uuid NOT NULL,
  checker text NOT NULL,
  -- The repair count when the check was written; the trigger sets it.
  round integer NOT NULL,
  passed boolean NOT NULL,
  result jsonb NOT NULL,
  theme_version_id uuid,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, job_id) REFERENCES build_jobs (store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (store_id, theme_version_id) REFERENCES theme_versions (store_id, id) ON DELETE CASCADE,
  CONSTRAINT job_checks_one_per_round_key UNIQUE (store_id, job_id, checker, round),
  CONSTRAINT job_checks_checker_check CHECK (checker IN ('theme_gate', 'data_check')),
  CONSTRAINT job_checks_round_check CHECK (round BETWEEN 0 AND 2),
  -- "Passed" is not taken on trust: the theme gate's own result must say so (all
  -- eleven checks), and a data check's result must carry the same verdict.
  CONSTRAINT job_checks_honest_check CHECK (
    CASE checker
      WHEN 'theme_gate' THEN theme_version_id IS NOT NULL AND passed = theme_gate_passed(result)
      ELSE theme_version_id IS NULL AND jsonb_typeof(result) = 'object' AND result -> 'passed' = to_jsonb(passed)
    END
  )
);

-- ---------------------------------------------------------------------------
-- job_tokens: the key a workshop presents to the relay and the tools door
-- (spec 12.6). Only the SHA-256 of the token is stored.
-- ---------------------------------------------------------------------------
CREATE TABLE job_tokens (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  job_id uuid NOT NULL,
  token_hash text NOT NULL,
  scopes text[] NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, job_id) REFERENCES build_jobs (store_id, id) ON DELETE CASCADE,
  CONSTRAINT job_tokens_hash_key UNIQUE (store_id, token_hash),
  CONSTRAINT job_tokens_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT job_tokens_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT job_tokens_scopes_check CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['theme', 'catalog', 'content']::text[])
);
CREATE INDEX job_tokens_job_idx ON job_tokens (store_id, job_id);

-- ---------------------------------------------------------------------------
-- build_jobs: a job is born queued and empty.
-- ---------------------------------------------------------------------------
CREATE FUNCTION build_jobs_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state <> 'queued' OR NEW.attempt <> 0 OR NEW.repair_count <> 0 OR NEW.model_requests <> 0
     OR NEW.theme_changed OR NEW.data_changed OR NEW.work_ms <> 0 OR NEW.state_since <> NEW.created_at THEN
    RAISE EXCEPTION 'build_jobs.born_queued: a job is created queued, with nothing done yet'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------
-- build_jobs: what an update may do. A "move" is a change of state, of the
-- recovery counter or of the reason; it must be an edge of the table above.
-- Everything else (a heartbeat, a counter, a flag) is an ordinary update.
-- ---------------------------------------------------------------------------
CREATE FUNCTION build_jobs_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  moved boolean;
  was_working boolean := OLD.state IN ('running', 'gating', 'repairing');
  is_working boolean := NEW.state IN ('running', 'gating', 'repairing');
BEGIN
  IF NEW.store_id <> OLD.store_id OR NEW.id <> OLD.id OR NEW.account_id <> OLD.account_id
     OR NEW.kind <> OLD.kind OR NEW.request <> OLD.request OR NEW.created_at <> OLD.created_at
     OR (NEW.base_theme_version_id IS DISTINCT FROM OLD.base_theme_version_id AND NEW.base_theme_version_id IS NOT NULL) THEN
    RAISE EXCEPTION 'build_jobs.immutable: who asked, what and when never change'
      USING ERRCODE = 'restrict_violation';
  END IF;

  moved := NEW.state <> OLD.state OR NEW.attempt <> OLD.attempt OR NEW.last_reason IS DISTINCT FROM OLD.last_reason;

  IF NOT moved THEN
    IF OLD.state IN ('succeeded', 'failed', 'cancelled', 'timed_out') THEN
      -- A finished job is frozen; only a deleted theme version may clear its links.
      IF (to_jsonb(NEW) - 'base_theme_version_id' - 'result_theme_version_id')
           IS DISTINCT FROM (to_jsonb(OLD) - 'base_theme_version_id' - 'result_theme_version_id')
         OR (NEW.result_theme_version_id IS DISTINCT FROM OLD.result_theme_version_id AND NEW.result_theme_version_id IS NOT NULL) THEN
        RAISE EXCEPTION 'build_jobs.frozen: a finished job does not change'
          USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.repair_count <> OLD.repair_count OR NEW.model_requests < OLD.model_requests
       OR (OLD.theme_changed AND NOT NEW.theme_changed) OR (OLD.data_changed AND NOT NEW.data_changed) THEN
      RAISE EXCEPTION 'build_jobs.counters: repairs change only with the move to repairing, requests and flags only go up'
        USING ERRCODE = 'check_violation';
    END IF;
    -- Kept by the trigger, never by the caller.
    NEW.state_since := OLD.state_since;
    NEW.work_ms := OLD.work_ms;
    NEW.work_started_at := OLD.work_started_at;
    RETURN NEW;
  END IF;

  IF NEW.last_reason IS NULL OR NOT build_job_transition_allowed(OLD.state, NEW.state, NEW.last_reason) THEN
    RAISE EXCEPTION 'build_jobs.transition: % -> % (%) is not allowed', OLD.state, NEW.state, coalesce(NEW.last_reason, 'no reason')
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.state = OLD.state THEN
    -- Recovery: the same state, one more attempt, the lease let go.
    IF NEW.attempt <> OLD.attempt + 1 THEN
      RAISE EXCEPTION 'build_jobs.attempt: a recovery adds exactly one attempt' USING ERRCODE = 'check_violation';
    END IF;
    NEW.state_since := OLD.state_since;
    NEW.lease_owner := NULL;
    NEW.heartbeat_at := NULL;
    NEW.work_ms := OLD.work_ms;
    NEW.work_started_at := OLD.work_started_at;
  ELSE
    IF NEW.attempt <> OLD.attempt THEN
      RAISE EXCEPTION 'build_jobs.attempt: only a recovery changes the attempt' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.state_since < OLD.state_since THEN
      RAISE EXCEPTION 'build_jobs.time: a job cannot enter a state before it left the last one' USING ERRCODE = 'check_violation';
    END IF;
    -- The lease: taken on the claim, kept while leased, let go otherwise.
    IF OLD.state = 'queued' AND is_working THEN
      IF NEW.lease_owner IS NULL THEN
        RAISE EXCEPTION 'build_jobs.lease: a claim names the worker' USING ERRCODE = 'check_violation';
      END IF;
    ELSIF was_working AND is_working THEN
      IF NEW.lease_owner IS DISTINCT FROM OLD.lease_owner THEN
        RAISE EXCEPTION 'build_jobs.lease: the lease stays with its worker' USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      NEW.lease_owner := NULL;
      NEW.heartbeat_at := NULL;
    END IF;
    -- Work time: leaving the working states adds the stretch just ended.
    IF was_working AND NOT is_working THEN
      NEW.work_ms := OLD.work_ms + greatest(0, floor(extract(epoch FROM (NEW.state_since - OLD.work_started_at)) * 1000))::bigint;
      NEW.work_started_at := NULL;
    ELSIF NOT was_working AND is_working THEN
      NEW.work_ms := OLD.work_ms;
      NEW.work_started_at := NEW.state_since;
    ELSE
      NEW.work_ms := OLD.work_ms;
      NEW.work_started_at := OLD.work_started_at;
    END IF;
  END IF;

  -- Repairs are counted by the move into repairing, nowhere else.
  IF NEW.state = 'repairing' AND OLD.state <> 'repairing' THEN
    IF NEW.repair_count <> OLD.repair_count + 1 THEN
      RAISE EXCEPTION 'build_jobs.counters: the move to repairing adds exactly one repair' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.repair_count <> OLD.repair_count THEN
    RAISE EXCEPTION 'build_jobs.counters: repairs change only with the move to repairing' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.model_requests < OLD.model_requests
     OR (OLD.theme_changed AND NOT NEW.theme_changed) OR (OLD.data_changed AND NOT NEW.data_changed) THEN
    RAISE EXCEPTION 'build_jobs.counters: requests and flags only go up' USING ERRCODE = 'check_violation';
  END IF;

  -- BLD-3: only the gate's own evidence makes a job succeeded.
  IF NEW.state = 'succeeded' THEN
    IF NOT (NEW.theme_changed OR NEW.data_changed) THEN
      RAISE EXCEPTION 'build_jobs.nothing_changed: a job that changed nothing has not succeeded'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.theme_changed AND (
         NEW.result_theme_version_id IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM job_checks c
           WHERE c.store_id = NEW.store_id AND c.job_id = NEW.id AND c.checker = 'theme_gate'
             AND c.passed AND c.round = NEW.repair_count AND c.theme_version_id = NEW.result_theme_version_id
         )) THEN
      RAISE EXCEPTION 'build_jobs.done: no passing theme_gate check for the result version in this round'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.data_changed AND NOT EXISTS (
         SELECT 1 FROM job_checks c
         WHERE c.store_id = NEW.store_id AND c.job_id = NEW.id AND c.checker = 'data_check'
           AND c.passed AND c.round = NEW.repair_count
       ) THEN
      RAISE EXCEPTION 'build_jobs.done: no passing data_check in this round' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- When a job ends, its tokens end with it, in the same transaction (spec 12.6).
CREATE FUNCTION build_jobs_revoke_tokens() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state IN ('succeeded', 'failed', 'cancelled', 'timed_out')
     AND OLD.state NOT IN ('succeeded', 'failed', 'cancelled', 'timed_out') THEN
    UPDATE job_tokens SET revoked_at = NEW.state_since
      WHERE store_id = NEW.store_id AND job_id = NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER guard_insert BEFORE INSERT ON build_jobs
  FOR EACH ROW EXECUTE FUNCTION build_jobs_guard_insert();
CREATE TRIGGER guard_update BEFORE UPDATE ON build_jobs
  FOR EACH ROW EXECUTE FUNCTION build_jobs_guard_update();
CREATE TRIGGER revoke_tokens AFTER UPDATE ON build_jobs
  FOR EACH ROW EXECUTE FUNCTION build_jobs_revoke_tokens();

-- ---------------------------------------------------------------------------
-- job_events: numbered per job under a lock on the job row; a finished job
-- takes only state events.
-- ---------------------------------------------------------------------------
CREATE FUNCTION job_events_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  job_state text;
BEGIN
  SELECT j.state INTO job_state FROM build_jobs j
    WHERE j.store_id = NEW.store_id AND j.id = NEW.job_id FOR NO KEY UPDATE;
  IF job_state IN ('succeeded', 'failed', 'cancelled', 'timed_out') AND NEW.kind <> 'state' THEN
    RAISE EXCEPTION 'job_events.ended: a finished job takes no more % events', NEW.kind
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(max(e.seq), 0) + 1 INTO NEW.seq FROM job_events e
    WHERE e.store_id = NEW.store_id AND e.job_id = NEW.job_id;
  RETURN NEW;
END
$$;

CREATE FUNCTION job_checks_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  job_state text;
  job_repairs integer;
BEGIN
  SELECT j.state, j.repair_count INTO job_state, job_repairs FROM build_jobs j
    WHERE j.store_id = NEW.store_id AND j.id = NEW.job_id FOR SHARE;
  IF job_state IS NOT NULL AND job_state <> 'gating' THEN
    RAISE EXCEPTION 'job_checks.not_gating: checks are written while the job is gating, not %', job_state
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.round := job_repairs;
  RETURN NEW;
END
$$;

CREATE FUNCTION job_checks_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'job_checks.immutable: a check never changes' USING ERRCODE = 'restrict_violation';
END
$$;

CREATE FUNCTION job_tokens_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  job_state text;
BEGIN
  -- Share-lock the job: it cannot end between this check and the insert, so
  -- the revocation at its end always sees the token.
  SELECT j.state INTO job_state FROM build_jobs j
    WHERE j.store_id = NEW.store_id AND j.id = NEW.job_id FOR SHARE;
  IF job_state IN ('succeeded', 'failed', 'cancelled', 'timed_out') OR NEW.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'job_tokens.ended: no token for a finished job' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION job_tokens_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.store_id <> OLD.store_id OR NEW.id <> OLD.id OR NEW.job_id <> OLD.job_id
     OR NEW.token_hash <> OLD.token_hash OR NEW.scopes <> OLD.scopes OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'job_tokens.immutable: only the expiry and the revocation of a token change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'job_tokens.revoked: a revoked token never changes' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER guard_insert BEFORE INSERT ON job_events
  FOR EACH ROW EXECUTE FUNCTION job_events_guard_insert();
CREATE TRIGGER guard_insert BEFORE INSERT ON job_checks
  FOR EACH ROW EXECUTE FUNCTION job_checks_guard_insert();
CREATE TRIGGER guard_update BEFORE UPDATE ON job_checks
  FOR EACH ROW EXECUTE FUNCTION job_checks_guard_update();
CREATE TRIGGER guard_insert BEFORE INSERT ON job_tokens
  FOR EACH ROW EXECUTE FUNCTION job_tokens_guard_insert();
CREATE TRIGGER guard_update BEFORE UPDATE ON job_tokens
  FOR EACH ROW EXECUTE FUNCTION job_tokens_guard_update();

-- ---------------------------------------------------------------------------
-- Row level security (spec 7.1) and privileges.
-- ---------------------------------------------------------------------------
ALTER TABLE build_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE build_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON build_jobs
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The worker lists what is due (store id and job id) with the platform role,
-- then does each job inside withStore as arabfy_app (spec 7.1). Only this table.
CREATE POLICY platform_read ON build_jobs FOR SELECT TO arabfy_platform USING (true);

ALTER TABLE job_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON job_events
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE job_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON job_checks
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE job_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON job_tokens
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- The application role changes only the columns a use case owns; who asked, what
-- and when are fixed, work time is kept by the trigger, and nothing is deleted
-- (retention is a platform job).
REVOKE UPDATE, DELETE, TRUNCATE ON build_jobs FROM arabfy_app;
GRANT UPDATE (
  state, state_since, last_reason, failure_reason, attempt, repair_count, model_requests,
  theme_changed, data_changed, result_theme_version_id, lease_owner, heartbeat_at
) ON build_jobs TO arabfy_app;
REVOKE UPDATE, DELETE, TRUNCATE ON job_events FROM arabfy_app;
REVOKE UPDATE, DELETE, TRUNCATE ON job_checks FROM arabfy_app;
REVOKE UPDATE, DELETE, TRUNCATE ON job_tokens FROM arabfy_app;
GRANT UPDATE (expires_at, revoked_at) ON job_tokens TO arabfy_app;
