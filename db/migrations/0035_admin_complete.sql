-- m9 admin console, completed (spec 13.5, 18). Runs as arabfy_migrator. Backward-compatible by
-- construction (spec section 6): one new table, two new functions, one new trigger; nothing is renamed.
--
-- The admin's metrics screen shows orders and sales per day. The platform role cannot read the orders table
-- (an order says who the shopper is), so the day totals are kept apart, by a trigger on the same insert that
-- plans_count already rides: one row per (store, UTC day, currency) with a count and a sum of minor units.
-- Nothing in it names a shopper: ids, a day, a currency code and two numbers.
--
-- The rows are per STORE on purpose. A platform-wide row per day would make every order of every store wait
-- on one lock; a row per store is only ever touched by the orders of that store, which already queue on the
-- store's own counters.
--
-- "Sales" here is the value of orders PLACED (a later rejection or expiry does not take it back), the same
-- rule the monthly allowance counts by (spec 14). The screen says so.
CREATE TABLE store_sales_daily (
  store_id uuid NOT NULL REFERENCES stores (id),
  day date NOT NULL,
  currency text NOT NULL,
  orders integer NOT NULL DEFAULT 0,
  total_minor bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, day, currency),
  CONSTRAINT store_sales_daily_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT store_sales_daily_count_check CHECK (orders >= 0 AND total_minor >= 0)
);
CREATE INDEX store_sales_daily_day_idx ON store_sales_daily (day, currency);

-- Row level security as every store table has it (TEN-3). The program may only read a store's own rows (the policy); the one writer is
-- the trigger below, which runs as the owner inside the order's own transaction (so the store scope is already set and the
-- policy passes), and the admin reads every store's rows through the platform role's policy.
ALTER TABLE store_sales_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_sales_daily FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON store_sales_daily
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON store_sales_daily FOR SELECT TO arabfy_platform
  USING (true);
REVOKE ALL ON store_sales_daily FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON store_sales_daily TO arabfy_app, arabfy_platform;

-- SECURITY DEFINER: the application role cannot write the table; the function runs as the migrator, which owns it.
CREATE FUNCTION admin_count_sale() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO public.store_sales_daily AS d (store_id, day, currency, orders, total_minor)
  VALUES (NEW.store_id, (NEW.created_at AT TIME ZONE 'UTC')::date, NEW.currency, 1, NEW.total_minor)
  ON CONFLICT (store_id, day, currency) DO UPDATE SET orders = d.orders + 1, total_minor = d.total_minor + EXCLUDED.total_minor;
  RETURN NEW;
END
$$;

CREATE TRIGGER admin_count_sale AFTER INSERT ON orders
  FOR EACH ROW EXECUTE FUNCTION admin_count_sale();

-- The orders that exist already. Each store is read under its own scope, as the application would read it.
DO $$
DECLARE
  one record;
BEGIN
  FOR one IN SELECT id FROM public.stores LOOP
    PERFORM set_config('app.store_id', one.id::text, true);
    INSERT INTO public.store_sales_daily (store_id, day, currency, orders, total_minor)
    SELECT o.store_id, (o.created_at AT TIME ZONE 'UTC')::date, o.currency, count(*), sum(o.total_minor)
      FROM public.orders o WHERE o.store_id = one.id
     GROUP BY o.store_id, (o.created_at AT TIME ZONE 'UTC')::date, o.currency
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.store_id', '', true);
END
$$;
