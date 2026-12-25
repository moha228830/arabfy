-- Spec 18.3 (PAY-1): how a store takes payment, one row per method. A method is on or off, may carry a
-- smallest and a largest order total it is offered for (measured before the method's own fee), and may
-- carry a fee. A store with no row for a method gets the registry's default (src/modules/orders/domain/payment-methods.ts),
-- so a new store needs no rows; the backfill file (0062) writes the rows of the stores that exist.
-- Only cash on delivery carries a fee for now: an order keeps that fee in cod_fee_minor and has no other fee column.
-- The older checkout_settings columns stay (expand only): a version still running reads and writes them.
CREATE TABLE store_payment_methods (
  store_id uuid NOT NULL REFERENCES stores (id),
  method text NOT NULL,
  enabled boolean NOT NULL,
  min_total_minor bigint,
  max_total_minor bigint,
  fee_minor bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (store_id, method),
  CONSTRAINT store_payment_methods_method_check CHECK (method IN ('cod', 'manual', 'card')),
  CONSTRAINT store_payment_methods_amounts_check CHECK (coalesce(min_total_minor, 0) >= 0 AND coalesce(max_total_minor, 0) >= 0 AND fee_minor >= 0),
  CONSTRAINT store_payment_methods_range_check CHECK (min_total_minor IS NULL OR max_total_minor IS NULL OR min_total_minor <= max_total_minor),
  CONSTRAINT store_payment_methods_fee_check CHECK (fee_minor = 0 OR method = 'cod'),
  CONSTRAINT store_payment_methods_version_check CHECK (version >= 1)
);

ALTER TABLE store_payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_payment_methods FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON store_payment_methods
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
