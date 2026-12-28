-- Spec 18.14 (m27 part A): affiliates. Runs as arabfy_migrator. Adds only.
--
-- A commission is not stored: it is worked out from the order as it stands (m27a_order_kept, 0200). What is stored is which
-- affiliate an order came from, at which rate, and what the merchant paid. So a refund after a payment is a negative line in the
-- next payment by itself. Money is bigint minor units; the platform moves none of it.

CREATE TABLE affiliate_settings (
  store_id uuid PRIMARY KEY REFERENCES stores (id),
  cookie_days integer NOT NULL DEFAULT 30,
  return_window_days integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL,
  CONSTRAINT affiliate_settings_check CHECK (cookie_days BETWEEN 1 AND 365 AND return_window_days BETWEEN 0 AND 365)
);

CREATE TABLE affiliates (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  code text NOT NULL,
  rate_percent numeric(5, 2) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  -- SHA-256 of the token of the affiliate's own page; null: no link, or it was taken back.
  page_token_hash text,
  created_at timestamptz NOT NULL,
  -- Deleting an affiliate erases what is theirs; the row stays for what was earned and paid.
  deleted_at timestamptz,
  PRIMARY KEY (store_id, id),
  CONSTRAINT affiliates_text_check CHECK (char_length(name) BETWEEN 1 AND 120 AND char_length(phone) <= 20 AND char_length(email) <= 254),
  CONSTRAINT affiliates_code_check CHECK (code ~ '^[a-z0-9_-]{3,32}$'),
  CONSTRAINT affiliates_rate_check CHECK (rate_percent >= 0 AND rate_percent <= 100)
);
CREATE UNIQUE INDEX affiliates_code_key ON affiliates (store_id, code) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX affiliates_token_key ON affiliates (page_token_hash) WHERE page_token_hash IS NOT NULL;

CREATE TABLE affiliate_clicks (
  store_id uuid NOT NULL REFERENCES stores (id),
  affiliate_id uuid NOT NULL,
  day date NOT NULL,
  clicks bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, affiliate_id, day),
  CONSTRAINT affiliate_clicks_affiliate_fkey FOREIGN KEY (store_id, affiliate_id) REFERENCES affiliates (store_id, id)
);

-- The affiliate of a cart, from the shopper's cookie at the checkout; the order copies it.
CREATE TABLE affiliate_carts (
  store_id uuid NOT NULL REFERENCES stores (id),
  cart_id uuid NOT NULL,
  affiliate_id uuid NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, cart_id),
  CONSTRAINT affiliate_carts_cart_fkey FOREIGN KEY (store_id, cart_id) REFERENCES carts (store_id, id) ON DELETE CASCADE,
  CONSTRAINT affiliate_carts_affiliate_fkey FOREIGN KEY (store_id, affiliate_id) REFERENCES affiliates (store_id, id)
);

CREATE TABLE affiliate_orders (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  affiliate_id uuid NOT NULL,
  rate_percent numeric(5, 2) NOT NULL,
  -- The affiliate's own order (same phone): it earns nothing.
  self_referral boolean NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, order_id),
  CONSTRAINT affiliate_orders_order_fkey FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT affiliate_orders_affiliate_fkey FOREIGN KEY (store_id, affiliate_id) REFERENCES affiliates (store_id, id)
);
CREATE INDEX affiliate_orders_affiliate_idx ON affiliate_orders (store_id, affiliate_id, created_at DESC);

CREATE TABLE affiliate_payouts (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  affiliate_id uuid NOT NULL,
  reference text NOT NULL DEFAULT '',
  paid_on date NOT NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL,
  created_by text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT affiliate_payouts_affiliate_fkey FOREIGN KEY (store_id, affiliate_id) REFERENCES affiliates (store_id, id),
  CONSTRAINT affiliate_payouts_check CHECK (amount_minor > 0 AND char_length(reference) <= 120)
);

CREATE TABLE affiliate_payout_lines (
  store_id uuid NOT NULL REFERENCES stores (id),
  payout_id uuid NOT NULL,
  order_id uuid NOT NULL,
  -- Negative: what a refund after an earlier payment takes off.
  amount_minor bigint NOT NULL,
  PRIMARY KEY (store_id, payout_id, order_id),
  CONSTRAINT affiliate_payout_lines_payout_fkey FOREIGN KEY (store_id, payout_id) REFERENCES affiliate_payouts (store_id, id),
  CONSTRAINT affiliate_payout_lines_order_fkey FOREIGN KEY (store_id, order_id) REFERENCES affiliate_orders (store_id, order_id),
  CONSTRAINT affiliate_payout_lines_amount_check CHECK (amount_minor <> 0)
);
CREATE INDEX affiliate_payout_lines_order_idx ON affiliate_payout_lines (store_id, order_id);

ALTER TABLE affiliate_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliates ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliates FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_clicks ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_clicks FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_carts FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_payouts FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_payout_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_payout_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON affiliate_settings USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON affiliates USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON affiliate_clicks USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON affiliate_carts USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON affiliate_orders USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON affiliate_payouts USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON affiliate_payout_lines USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The affiliate's page is found by its token before the store is known.
CREATE POLICY platform_read ON affiliates FOR SELECT TO arabfy_platform USING (page_token_hash IS NOT NULL);
REVOKE SELECT ON affiliates FROM arabfy_platform;
GRANT SELECT (store_id, id, page_token_hash) ON affiliates TO arabfy_platform;

REVOKE DELETE, TRUNCATE ON affiliates, affiliate_orders, affiliate_payouts, affiliate_payout_lines FROM arabfy_app;
REVOKE UPDATE ON affiliate_orders, affiliate_payouts, affiliate_payout_lines FROM arabfy_app;

-- The order takes the affiliate of its cart (the checkout names the cart for the order's transaction, as for the visit: 0171).
CREATE FUNCTION m27a_orders_affiliate() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  cart uuid := NULLIF(current_setting('app.traffic_cart', true), '')::uuid;
BEGIN
  IF cart IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.affiliate_orders (store_id, order_id, affiliate_id, rate_percent, self_referral, created_at)
  SELECT NEW.store_id, NEW.id, a.id, a.rate_percent, a.phone <> '' AND a.phone = NEW.phone, NEW.created_at
    FROM public.affiliate_carts c JOIN public.affiliates a ON a.store_id = c.store_id AND a.id = c.affiliate_id
   WHERE c.store_id = NEW.store_id AND c.cart_id = cart AND a.enabled AND a.deleted_at IS NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER m27a_orders_affiliate AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION m27a_orders_affiliate();
