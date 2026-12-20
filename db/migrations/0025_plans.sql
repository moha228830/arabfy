-- m7 plans, limits and the monthly order allowance (spec section 14, PLN-1, PLN-2).
-- Runs as arabfy_migrator. Backward-compatible by construction (spec section 6): new tables, new
-- functions, and triggers that only refuse an INSERT past a plan limit.
--
-- THREE PLANS, and the numbers in them are PLACEHOLDERS. The owner decides the real limits and
-- prices (spec decision 3, due before m7 ships). They live in ONE place, the INSERT below; changing a
-- number later is one UPDATE in a new migration, and nothing else in the code names a number. A NULL
-- limit means unlimited. Speed, memory, protection and isolation never differ by plan: a plan holds
-- commercial limits only.
--
-- What each rule is, and where the database holds it:
--   * products per store, staff per store, stores per account: a BEFORE INSERT trigger refuses the
--     row past the limit (`plans.limit_*`), under an advisory lock so two at once cannot both pass.
--     Nothing is ever deleted when a limit is lowered under what exists: only the next INSERT is refused.
--   * orders per cycle: an AFTER INSERT trigger on orders counts the order and NEVER refuses it
--     (spec 14: a refused order loses the merchant a sale). Every order counts, including one that is
--     later rejected or expires. At 80% and at 100% an alert row is written once per (store, cycle,
--     threshold): the primary key is the guarantee, so concurrent orders cannot alert twice. The alert
--     is also an outbox event (`plan.allowance_reached`, docs/design/events).
--   * a cycle runs from the day of the month the plan started (an account's plan starts the day the
--     account was made unless an admin set one); on a month too short for that day it starts on the
--     last day. Cycle boundaries are 00:00 UTC.
--
-- Time: the trigger reads the order's own created_at, which the application took from its injected
-- clock; the database never reads its own clock here.

-- ---------------------------------------------------------------------------
-- plans: the three plans. A PLATFORM table (no store_id, no row level security): the same for every
-- store, read by every transaction through plan_of_store(), written only by a migration.
-- ---------------------------------------------------------------------------
CREATE TABLE plans (
  code text PRIMARY KEY,
  position integer NOT NULL UNIQUE,
  name_ar text NOT NULL,
  name_en text NOT NULL,
  -- NULL = unlimited.
  max_orders integer,
  max_stores integer,
  max_products integer,
  max_staff integer,
  ai_monthly_micro_usd bigint,
  storage_bytes bigint,
  CONSTRAINT plans_code_check CHECK (code ~ '^[a-z][a-z0-9_]*$'),
  CONSTRAINT plans_limits_check CHECK (
    coalesce(max_orders, 1) > 0 AND coalesce(max_stores, 1) > 0 AND coalesce(max_products, 1) > 0
    AND coalesce(max_staff, 0) >= 0 AND coalesce(ai_monthly_micro_usd, 0) >= 0 AND coalesce(storage_bytes, 0) >= 0
  )
);

-- PLACEHOLDER NUMBERS: the owner's decision. Prices do not exist yet (no billing in the first version).
INSERT INTO plans (code, position, name_ar, name_en, max_orders, max_stores, max_products, max_staff, ai_monthly_micro_usd, storage_bytes) VALUES
  ('starter', 1, 'الأساسية', 'Starter', 50, 3, 500, 5, 5000000, 104857600),
  ('growth', 2, 'النمو', 'Growth', 200, 10, 5000, 20, 20000000, 1073741824),
  ('scale', 3, 'الانطلاق', 'Scale', NULL, 50, NULL, 100, 100000000, 10737418240);

-- Only a migration changes a plan.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON plans FROM arabfy_app, arabfy_platform;
GRANT SELECT ON plans TO arabfy_app, arabfy_platform;

-- ---------------------------------------------------------------------------
-- account_plans: the plan an account is on. A PLATFORM table: an account exists before any store.
-- No row means the first plan. The platform admin changes it through the application role.
-- started_at anchors the cycles and never moves when the plan changes.
-- ---------------------------------------------------------------------------
CREATE TABLE account_plans (
  account_id uuid PRIMARY KEY REFERENCES accounts (id),
  plan_code text NOT NULL REFERENCES plans (code),
  started_at timestamptz NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid
);

REVOKE ALL ON account_plans FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT ON account_plans TO arabfy_app;
GRANT UPDATE (plan_code, changed_at, changed_by) ON account_plans TO arabfy_app;
GRANT SELECT ON account_plans TO arabfy_platform;

-- ---------------------------------------------------------------------------
-- The cycle: the start of the one that holds `p_at`, for a plan that started at `p_anchor`.
-- ---------------------------------------------------------------------------
CREATE FUNCTION plan_cycle_in_month(p_month timestamp, p_day integer) RETURNS timestamp
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT p_month + (least(p_day, extract(day FROM p_month + interval '1 month' - interval '1 day')::integer) - 1) * interval '1 day'
$$;

CREATE FUNCTION plan_cycle_start(p_anchor timestamptz, p_at timestamptz) RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
           WHEN (p_at AT TIME ZONE 'UTC') < public.plan_cycle_in_month(m.this_month, d.day) THEN public.plan_cycle_in_month(m.this_month - interval '1 month', d.day)
           ELSE public.plan_cycle_in_month(m.this_month, d.day)
         END AT TIME ZONE 'UTC'
  FROM (SELECT date_trunc('month', p_at AT TIME ZONE 'UTC') AS this_month) AS m,
       (SELECT extract(day FROM p_anchor AT TIME ZONE 'UTC')::integer AS day) AS d
$$;

GRANT EXECUTE ON FUNCTION plan_cycle_in_month(timestamp, integer), plan_cycle_start(timestamptz, timestamptz) TO arabfy_app, arabfy_platform;

-- ---------------------------------------------------------------------------
-- The plan of a store: its owner's plan, the start of its cycles, and how many live stores the owner
-- has. The application role cannot read stores, accounts or account_plans freely, so it asks here, and
-- is answered only for the store its transaction was opened for (a superuser, repairing by hand, may ask
-- for any); for another store it gets no row, and the caller's own row level security does the refusing.
-- ---------------------------------------------------------------------------
CREATE FUNCTION plan_of_store(p_store uuid) RETURNS TABLE (
  o_code text, o_anchor timestamptz, o_max_orders integer, o_max_stores integer, o_max_products integer,
  o_max_staff integer, o_ai bigint, o_storage bigint, o_owner_stores bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF p_store IS DISTINCT FROM NULLIF(current_setting('app.store_id', true), '')::uuid
     AND NOT coalesce((SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = session_user), false) THEN
    RETURN; -- not this transaction's store: nothing is told, and row level security refuses whatever else was asked
  END IF;
  RETURN QUERY
  SELECT p.code, coalesce(ap.started_at, a.created_at, s.created_at), p.max_orders, p.max_stores, p.max_products,
         p.max_staff, p.ai_monthly_micro_usd, p.storage_bytes,
         (SELECT count(*) FROM public.stores o WHERE o.owner_account_id = s.owner_account_id AND o.status <> 'deleted')
  FROM public.stores s
  LEFT JOIN public.accounts a ON a.id = s.owner_account_id
  LEFT JOIN public.account_plans ap ON ap.account_id = s.owner_account_id
  JOIN public.plans p ON p.code = coalesce(ap.plan_code, (SELECT f.code FROM public.plans f ORDER BY f.position LIMIT 1))
  WHERE s.id = p_store;
END
$$;

GRANT EXECUTE ON FUNCTION plan_of_store(uuid) TO arabfy_app;

-- ---------------------------------------------------------------------------
-- The limits apply to the application, never to a superuser (a repair by hand, a seed, a bulk load): the
-- application role is not one. Each raises `plans.limit_<what>: <limit>`; the repositories turn it into the module's error.
-- ---------------------------------------------------------------------------
CREATE FUNCTION plans_is_superuser() RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce((SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = session_user), false)
$$;

GRANT EXECUTE ON FUNCTION plans_is_superuser() TO arabfy_app, arabfy_platform;

CREATE FUNCTION plans_guard_products() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  cap integer;
BEGIN
  IF public.plans_is_superuser() THEN RETURN NEW; END IF;
  SELECT o_max_products INTO cap FROM public.plan_of_store(NEW.store_id);
  IF cap IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('plans.products:' || NEW.store_id::text, 0));
  IF (SELECT count(*) FROM public.catalog_products WHERE store_id = NEW.store_id) >= cap THEN
    RAISE EXCEPTION 'plans.limit_products: %', cap USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER plans_limit BEFORE INSERT ON catalog_products
  FOR EACH ROW EXECUTE FUNCTION plans_guard_products();

CREATE FUNCTION plans_guard_staff() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  cap integer;
BEGIN
  IF NEW.role <> 'staff' THEN RETURN NEW; END IF;
  IF public.plans_is_superuser() THEN RETURN NEW; END IF;
  SELECT o_max_staff INTO cap FROM public.plan_of_store(NEW.store_id);
  IF cap IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('plans.staff:' || NEW.store_id::text, 0));
  IF (SELECT count(*) FROM public.store_members WHERE store_id = NEW.store_id AND role = 'staff') >= cap THEN
    RAISE EXCEPTION 'plans.limit_staff: %', cap USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER plans_limit BEFORE INSERT ON store_members
  FOR EACH ROW EXECUTE FUNCTION plans_guard_staff();

-- Stores per account. It fires inside create_store (a SECURITY DEFINER function of 0008), so it runs as
-- the migrator and reads the platform tables itself. A closed store still counts (it can be reopened for
-- 30 days); a deleted one does not.
CREATE FUNCTION plans_guard_stores() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  cap integer;
BEGIN
  IF NEW.owner_account_id IS NULL OR public.plans_is_superuser() THEN RETURN NEW; END IF;
  SELECT p.max_stores INTO cap
    FROM public.plans p
   WHERE p.code = coalesce(
     (SELECT ap.plan_code FROM public.account_plans ap WHERE ap.account_id = NEW.owner_account_id),
     (SELECT f.code FROM public.plans f ORDER BY f.position LIMIT 1));
  IF cap IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('plans.stores:' || NEW.owner_account_id::text, 0));
  IF (SELECT count(*) FROM public.stores o WHERE o.owner_account_id = NEW.owner_account_id AND o.status <> 'deleted') >= cap THEN
    RAISE EXCEPTION 'plans.limit_stores: %', cap USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER plans_limit BEFORE INSERT ON stores
  FOR EACH ROW EXECUTE FUNCTION plans_guard_stores();

-- ---------------------------------------------------------------------------
-- The order allowance. One row per store and cycle holds the count and the overage; one row per
-- (store, cycle, threshold) says the alert was raised, and its primary key makes "once" a fact of the
-- database.
-- ---------------------------------------------------------------------------
CREATE TABLE order_allowance_cycles (
  store_id uuid NOT NULL REFERENCES stores (id),
  cycle_start timestamptz NOT NULL,
  -- The entity of the alert events of this cycle.
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  orders_count integer NOT NULL DEFAULT 0,
  -- How many of the orders came after the allowance was used up. NULL allowance: never any.
  overage_count integer NOT NULL DEFAULT 0,
  -- The allowance as of the last order (a plan may change mid-cycle); NULL = unlimited.
  allowance integer,
  first_overage_at timestamptz,
  PRIMARY KEY (store_id, cycle_start),
  CONSTRAINT order_allowance_cycles_id_key UNIQUE (store_id, id),
  CONSTRAINT order_allowance_cycles_count_check CHECK (orders_count >= 0 AND overage_count >= 0 AND overage_count <= orders_count),
  CONSTRAINT order_allowance_cycles_allowance_check CHECK (allowance IS NULL OR allowance > 0)
);

ALTER TABLE order_allowance_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_allowance_cycles FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON order_allowance_cycles
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON order_allowance_cycles FOR SELECT TO arabfy_platform
  USING (true);

-- The counter is kept by the trigger only: no one deletes or truncates it.
REVOKE DELETE, TRUNCATE ON order_allowance_cycles FROM arabfy_app, arabfy_platform;

CREATE TABLE order_allowance_alerts (
  store_id uuid NOT NULL REFERENCES stores (id),
  cycle_start timestamptz NOT NULL,
  threshold integer NOT NULL,
  raised_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, cycle_start, threshold),
  FOREIGN KEY (store_id, cycle_start) REFERENCES order_allowance_cycles (store_id, cycle_start),
  CONSTRAINT order_allowance_alerts_threshold_check CHECK (threshold IN (80, 100))
);

ALTER TABLE order_allowance_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_allowance_alerts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON order_allowance_alerts
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON order_allowance_alerts FOR SELECT TO arabfy_platform
  USING (true);

-- An alert is never changed or taken back.
REVOKE UPDATE, DELETE, TRUNCATE ON order_allowance_alerts FROM arabfy_app, arabfy_platform;

-- Counts one new order. It never raises: the order path must not fail or wait on a plan. The count row
-- is locked until the order's transaction ends, which the order counter row already does for the store,
-- and always AFTER it (the number is taken before the insert), so the lock order is the same everywhere.
CREATE FUNCTION plans_count_order() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  plan record;
  cycle timestamptz;
  cycle_row record;
  level integer;
  raised integer;
BEGIN
  SELECT * INTO plan FROM public.plan_of_store(NEW.store_id);
  IF NOT FOUND THEN RETURN NEW; END IF;
  cycle := public.plan_cycle_start(plan.o_anchor, NEW.created_at);

  INSERT INTO public.order_allowance_cycles AS c (store_id, cycle_start, orders_count, overage_count, allowance, first_overage_at)
  VALUES (NEW.store_id, cycle, 1, CASE WHEN plan.o_max_orders IS NOT NULL AND 1 > plan.o_max_orders THEN 1 ELSE 0 END,
          plan.o_max_orders, CASE WHEN plan.o_max_orders IS NOT NULL AND 1 > plan.o_max_orders THEN NEW.created_at END)
  ON CONFLICT (store_id, cycle_start) DO UPDATE SET
    orders_count = c.orders_count + 1,
    allowance = EXCLUDED.allowance,
    overage_count = c.overage_count + CASE WHEN EXCLUDED.allowance IS NOT NULL AND c.orders_count + 1 > EXCLUDED.allowance THEN 1 ELSE 0 END,
    first_overage_at = coalesce(c.first_overage_at, CASE WHEN EXCLUDED.allowance IS NOT NULL AND c.orders_count + 1 > EXCLUDED.allowance THEN NEW.created_at END)
  RETURNING c.id, c.orders_count INTO cycle_row;

  IF plan.o_max_orders IS NULL THEN RETURN NEW; END IF;
  FOREACH level IN ARRAY ARRAY[80, 100] LOOP
    CONTINUE WHEN cycle_row.orders_count * 100 < level * plan.o_max_orders;
    INSERT INTO public.order_allowance_alerts (store_id, cycle_start, threshold, raised_at)
    VALUES (NEW.store_id, cycle, level, NEW.created_at)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS raised = ROW_COUNT;
    IF raised = 1 THEN
      -- Ids, counts and a time only (EVT-2). The entity is the cycle; its version is 1 for 80% and 2 for 100%.
      INSERT INTO public.outbox_events (store_id, id, type, entity_type, entity_id, entity_version, payload, created_at, next_attempt_at)
      VALUES (NEW.store_id, gen_random_uuid(), 'plan.allowance_reached', 'order_allowance', cycle_row.id, CASE level WHEN 80 THEN 1 ELSE 2 END,
              jsonb_build_object('threshold', level, 'used', cycle_row.orders_count, 'allowance', plan.o_max_orders,
                                 'cycleStart', to_char(cycle AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
              NEW.created_at, NEW.created_at);
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;

CREATE TRIGGER plans_count AFTER INSERT ON orders
  FOR EACH ROW EXECUTE FUNCTION plans_count_order();
