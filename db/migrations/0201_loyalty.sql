-- Spec 18.14 (m27 part A): loyalty points. Runs as arabfy_migrator. Adds only.
--
-- One ledger row per change, in one of two buckets (pending, available). The account row is a cache of the sums, moved in the
-- same transaction; a redemption is a conditional update, so two orders never spend more than the balance. A take-back may leave
-- the available balance below zero; the next earnings pay it off.

CREATE TABLE loyalty_settings (
  store_id uuid PRIMARY KEY REFERENCES stores (id),
  enabled boolean NOT NULL DEFAULT false,
  -- Points per one unit of the currency, a decimal such as 1 or 0.5.
  earn_rate numeric(10, 4) NOT NULL DEFAULT 1,
  point_value_minor bigint NOT NULL DEFAULT 1,
  min_redeem_points bigint NOT NULL DEFAULT 0,
  max_share_percent integer NOT NULL DEFAULT 50,
  expiry_months integer,
  welcome_points bigint NOT NULL DEFAULT 0,
  return_window_days integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL,
  CONSTRAINT loyalty_settings_check CHECK (earn_rate >= 0 AND earn_rate <= 1000 AND point_value_minor >= 1 AND point_value_minor <= 1000000
    AND min_redeem_points >= 0 AND max_share_percent BETWEEN 1 AND 100 AND (expiry_months IS NULL OR expiry_months BETWEEN 1 AND 120)
    AND welcome_points >= 0 AND welcome_points <= 1000000 AND return_window_days BETWEEN 0 AND 365)
);

CREATE TABLE loyalty_accounts (
  store_id uuid NOT NULL REFERENCES stores (id),
  customer_id uuid NOT NULL,
  available bigint NOT NULL DEFAULT 0,
  pending bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, customer_id),
  CONSTRAINT loyalty_accounts_customer_fkey FOREIGN KEY (store_id, customer_id) REFERENCES customers (store_id, id),
  CONSTRAINT loyalty_accounts_pending_check CHECK (pending >= 0)
);
CREATE INDEX loyalty_accounts_top_idx ON loyalty_accounts (store_id, available DESC, customer_id);

CREATE TABLE loyalty_ledger (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  customer_id uuid NOT NULL,
  kind text NOT NULL,
  bucket text NOT NULL,
  points bigint NOT NULL,
  order_id uuid,
  reason text NOT NULL DEFAULT '',
  actor_kind text NOT NULL,
  actor_id text NOT NULL,
  at timestamptz NOT NULL,
  expires_at timestamptz,
  -- A row that may be written once (a welcome bonus) says so here.
  once_key text,
  PRIMARY KEY (store_id, id),
  CONSTRAINT loyalty_ledger_once_key UNIQUE (store_id, once_key),
  CONSTRAINT loyalty_ledger_customer_fkey FOREIGN KEY (store_id, customer_id) REFERENCES loyalty_accounts (store_id, customer_id),
  CONSTRAINT loyalty_ledger_kind_check CHECK (kind IN ('pending', 'earn', 'redeem', 'redeem_return', 'takeback', 'expire', 'adjust', 'welcome')),
  CONSTRAINT loyalty_ledger_bucket_check CHECK (bucket IN ('pending', 'available') AND points <> 0),
  CONSTRAINT loyalty_ledger_reason_check CHECK (char_length(reason) <= 300)
);
CREATE INDEX loyalty_ledger_customer_idx ON loyalty_ledger (store_id, customer_id, seq);
CREATE INDEX loyalty_ledger_order_idx ON loyalty_ledger (store_id, order_id);
CREATE INDEX loyalty_ledger_expiry_idx ON loyalty_ledger (expires_at) WHERE expires_at IS NOT NULL;

-- What an order earns by, as the programme was when the order was made.
CREATE TABLE loyalty_orders (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  earn_rate numeric(10, 4) NOT NULL,
  return_window_days integer NOT NULL,
  expiry_months integer,
  welcome_points bigint NOT NULL,
  -- Still waiting for the order to be completed and the window to pass.
  open boolean NOT NULL DEFAULT true,
  PRIMARY KEY (store_id, order_id),
  CONSTRAINT loyalty_orders_account_fkey FOREIGN KEY (store_id, customer_id) REFERENCES loyalty_accounts (store_id, customer_id)
);
CREATE INDEX loyalty_orders_open_idx ON loyalty_orders (store_id) WHERE open;

CREATE TABLE loyalty_redemptions (
  store_id uuid NOT NULL REFERENCES stores (id),
  -- No foreign key to orders: taken before the order row is written, in its transaction.
  order_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  points bigint NOT NULL,
  amount_minor bigint NOT NULL,
  returned boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, order_id),
  CONSTRAINT loyalty_redemptions_account_fkey FOREIGN KEY (store_id, customer_id) REFERENCES loyalty_accounts (store_id, customer_id),
  CONSTRAINT loyalty_redemptions_check CHECK (points > 0 AND amount_minor > 0)
);

ALTER TABLE loyalty_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE loyalty_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE loyalty_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_ledger FORCE ROW LEVEL SECURITY;
ALTER TABLE loyalty_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE loyalty_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_redemptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON loyalty_settings USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON loyalty_accounts USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON loyalty_ledger USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON loyalty_orders USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON loyalty_redemptions USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The jobs ask, across stores, only which store has something to do.
CREATE POLICY platform_read ON loyalty_orders FOR SELECT TO arabfy_platform USING (open);
CREATE POLICY platform_read ON loyalty_ledger FOR SELECT TO arabfy_platform USING (expires_at IS NOT NULL);
REVOKE SELECT ON loyalty_orders, loyalty_ledger FROM arabfy_platform;
GRANT SELECT (store_id, open) ON loyalty_orders TO arabfy_platform;
GRANT SELECT (store_id, expires_at) ON loyalty_ledger TO arabfy_platform;

REVOKE UPDATE, DELETE, TRUNCATE ON loyalty_ledger FROM arabfy_app;
-- Only the reason of a row may change, and only to nothing (an erased shopper's).
GRANT UPDATE (reason) ON loyalty_ledger TO arabfy_app;
CREATE FUNCTION m27a_loyalty_ledger_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.reason = '' AND (to_jsonb(NEW) - 'reason') = (to_jsonb(OLD) - 'reason') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'loyalty.ledger_immutable: a ledger row is added, never changed or removed' USING ERRCODE = 'check_violation';
END
$$;
CREATE TRIGGER loyalty_ledger_guard BEFORE UPDATE OR DELETE ON loyalty_ledger FOR EACH ROW EXECUTE FUNCTION m27a_loyalty_ledger_guard();

CREATE FUNCTION m27a_erase_loyalty() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.loyalty_ledger SET reason = '' WHERE store_id = NEW.store_id AND customer_id = NEW.id AND reason <> '';
  RETURN NULL;
END
$$;
CREATE TRIGGER m27a_erase_loyalty AFTER UPDATE OF erased_at ON customers FOR EACH ROW
  WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL) EXECUTE FUNCTION m27a_erase_loyalty();
