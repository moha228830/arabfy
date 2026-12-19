-- m2 usage ledger and cost caps (spec section 12.6). Runs as arabfy_migrator.
-- Backward-compatible by construction (spec section 6).
--
-- usage_entries is the ONE ledger of what the model provider costs: the relay
-- writes a row per model request, the tools door one per image. A row is written
-- `pending` BEFORE the provider is called and settled afterwards from the
-- provider's reported cost; one not settled within 15 minutes is settled by an
-- estimate. Costs are integers in micro-dollars (1 USD = 1_000_000), never
-- floats (section 6).
--
-- job_id carries no foreign key: jobs are another module's table, and a ledger
-- row must outlive the job it was written for.

CREATE TABLE usage_entries (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  job_id uuid NOT NULL,
  -- Accounts arrive in m3; until then the id is data the job token carries.
  account_id uuid NOT NULL,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  -- What the row is counted at while it is pending, and what an estimated row settles at.
  estimate_micro_usd bigint NOT NULL,
  -- NULL until settled.
  cost_micro_usd bigint,
  -- The provider's own id for the response or the generation (never a secret).
  provider_id text,
  model text,
  -- The typed kind of the provider failure that ended the request, if one did.
  error_kind text,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  PRIMARY KEY (store_id, id),
  CONSTRAINT usage_entries_kind_check CHECK (kind IN ('model', 'image')),
  CONSTRAINT usage_entries_status_check CHECK (status IN ('pending', 'settled', 'estimated')),
  CONSTRAINT usage_entries_estimate_check CHECK (estimate_micro_usd >= 0),
  CONSTRAINT usage_entries_cost_check CHECK (cost_micro_usd IS NULL OR cost_micro_usd >= 0),
  CONSTRAINT usage_entries_error_kind_check CHECK (
    error_kind IS NULL OR error_kind IN ('rate_limited', 'unavailable', 'bad_request', 'auth', 'timeout', 'unknown')
  ),
  -- Pending has no cost and no settle time; the other two have both.
  CONSTRAINT usage_entries_settled_check CHECK (
    CASE status
      WHEN 'pending' THEN cost_micro_usd IS NULL AND settled_at IS NULL
      ELSE cost_micro_usd IS NOT NULL AND settled_at IS NOT NULL
    END
  )
);

CREATE INDEX usage_entries_job_idx ON usage_entries (store_id, job_id);
CREATE INDEX usage_entries_account_idx ON usage_entries (account_id, created_at);
CREATE INDEX usage_entries_created_idx ON usage_entries (created_at);
CREATE INDEX usage_entries_pending_idx ON usage_entries (created_at) WHERE status = 'pending';

ALTER TABLE usage_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_entries FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_select ON usage_entries FOR SELECT
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_insert ON usage_entries FOR INSERT
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_update ON usage_entries FOR UPDATE
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The caps add up across stores (an account's month, the platform's day), so the
-- platform role reads every row; it can never write one.
CREATE POLICY platform_read ON usage_entries FOR SELECT TO arabfy_platform
  USING (true);

-- A row is never deleted, and only what settling changes can be updated.
REVOKE UPDATE, DELETE, TRUNCATE ON usage_entries FROM arabfy_app;
GRANT UPDATE (status, cost_micro_usd, provider_id, error_kind, settled_at) ON usage_entries TO arabfy_app;
REVOKE DELETE, TRUNCATE ON usage_entries FROM arabfy_platform;

-- Settling happens once: pending -> settled | estimated. A settled row is final.
CREATE FUNCTION usage_entries_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'usage_entries.final: a settled ledger row never changes'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'pending' THEN
    RAISE EXCEPTION 'usage_entries.settle: an update must settle the row'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER usage_entries_guard_update BEFORE UPDATE ON usage_entries
  FOR EACH ROW EXECUTE FUNCTION usage_entries_guard_update();

-- ---------------------------------------------------------------------------
-- usage_limits: platform settings with no store (so it has no store_id and no
-- RLS, like stores). 'account_monthly' rows are an account's monthly budget
-- (from its plan); the single 'platform_daily' row is the platform admin's
-- daily breaker. Absent a row, the configured default applies.
-- ---------------------------------------------------------------------------
CREATE TABLE usage_limits (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  account_id uuid,
  limit_micro_usd bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT usage_limits_kind_check CHECK (kind IN ('account_monthly', 'platform_daily')),
  CONSTRAINT usage_limits_limit_check CHECK (limit_micro_usd >= 0),
  CONSTRAINT usage_limits_account_check CHECK ((kind = 'account_monthly') = (account_id IS NOT NULL))
);

CREATE UNIQUE INDEX usage_limits_account_key ON usage_limits (account_id) WHERE kind = 'account_monthly';
CREATE UNIQUE INDEX usage_limits_platform_key ON usage_limits (kind) WHERE kind = 'platform_daily';

REVOKE ALL ON usage_limits FROM arabfy_app;
GRANT SELECT, INSERT, UPDATE ON usage_limits TO arabfy_app;
