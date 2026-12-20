-- m5 checkout: the server-side cart, coupons and their redemptions, delivery zones
-- and the cash-on-delivery fee (spec 10.1, 10.2; ORD-1, ORD-2, ORD-3, ORD-18, ORD-19).
-- Runs as arabfy_migrator. Backward-compatible by construction (spec 6): it adds
-- tables and touches no existing one.
--
-- What lives here, in the database, so no code path can get around it:
--   * a coupon code is unique in a store, however it is cased;
--   * a coupon is a percent (above 0, up to 100) or a fixed amount (above 0), never both;
--   * an order holds a coupon at most once (the redemption's key is the order), so the
--     count is taken and given back exactly once: giving back marks the row, it never
--     deletes it, and a second give-back finds nothing left to mark;
--   * the count of a coupon is the number of its redemptions not given back. It is
--     derived, never stored, so it cannot drift from the rows;
--   * a cart is found by the SHA-256 of its token, never by the token (spec 10.1);
--   * a cart line points at a variant of the SAME store (composite key), and goes with
--     the variant if the variant is deleted;
--   * money is an integer in the smallest unit of the store's currency, never below zero.

-- ---------------------------------------------------------------------------
-- checkout_settings: one row per store, written the first time the merchant
-- saves it. No row means the cash-on-delivery fee is off.
-- ---------------------------------------------------------------------------
CREATE TABLE checkout_settings (
  store_id uuid NOT NULL REFERENCES stores (id),
  cod_fee_enabled boolean NOT NULL DEFAULT false,
  cod_fee_amount bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id),
  CONSTRAINT checkout_settings_cod_fee_check CHECK (cod_fee_amount >= 0)
);

-- ---------------------------------------------------------------------------
-- delivery_zones: named by the merchant, each with a fixed fee and an optional
-- free-delivery threshold, compared with the subtotal AFTER the discount.
-- ---------------------------------------------------------------------------
CREATE TABLE delivery_zones (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  name_ar text NOT NULL DEFAULT '',
  name_en text NOT NULL DEFAULT '',
  fee_amount bigint NOT NULL,
  free_threshold bigint,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT delivery_zones_name_check CHECK (btrim(name_ar) <> '' OR btrim(name_en) <> ''),
  CONSTRAINT delivery_zones_name_length_check CHECK (char_length(name_ar) <= 100 AND char_length(name_en) <= 100),
  CONSTRAINT delivery_zones_fee_check CHECK (fee_amount >= 0),
  CONSTRAINT delivery_zones_threshold_check CHECK (free_threshold IS NULL OR free_threshold >= 0)
);
CREATE INDEX delivery_zones_active_idx ON delivery_zones (store_id, id) WHERE active;

-- ---------------------------------------------------------------------------
-- coupons: a percent (numeric with four decimals, read back as text and never
-- as a float) or a fixed amount, with an optional use limit and expiry.
-- ---------------------------------------------------------------------------
CREATE TABLE coupons (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  code text NOT NULL,
  kind text NOT NULL,
  percent numeric(7, 4),
  amount bigint,
  max_uses integer,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT coupons_code_check CHECK (code = btrim(code) AND char_length(code) BETWEEN 1 AND 40),
  CONSTRAINT coupons_kind_check CHECK (kind IN ('percent', 'fixed')),
  CONSTRAINT coupons_value_check CHECK (
    (kind = 'percent' AND percent IS NOT NULL AND percent > 0 AND percent <= 100 AND amount IS NULL)
    OR (kind = 'fixed' AND amount IS NOT NULL AND amount > 0 AND percent IS NULL)
  ),
  CONSTRAINT coupons_max_uses_check CHECK (max_uses IS NULL OR max_uses > 0)
);
CREATE UNIQUE INDEX coupons_code_key ON coupons (store_id, lower(code));

-- ---------------------------------------------------------------------------
-- coupon_redemptions: one row per order that holds a coupon. `released_at` is set
-- once when the order is rejected, expires or is cancelled (spec 10.1, ORD-18).
-- order_id has no foreign key: the order is created in the same transaction by
-- the orders module, which owns its own tables.
-- ---------------------------------------------------------------------------
CREATE TABLE coupon_redemptions (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  coupon_id uuid NOT NULL,
  discount_amount bigint NOT NULL,
  held_at timestamptz NOT NULL,
  released_at timestamptz,
  PRIMARY KEY (store_id, order_id),
  CONSTRAINT coupon_redemptions_coupon_fkey FOREIGN KEY (store_id, coupon_id)
    REFERENCES coupons (store_id, id) ON DELETE RESTRICT,
  CONSTRAINT coupon_redemptions_discount_check CHECK (discount_amount >= 0)
);
CREATE INDEX coupon_redemptions_held_idx ON coupon_redemptions (store_id, coupon_id) WHERE released_at IS NULL;

-- ---------------------------------------------------------------------------
-- carts: found by the hash of the 128-bit token in the shopper's cookie.
-- `updated_at` is the last activity: a cart idle for 30 days is swept (spec 10.1).
-- ---------------------------------------------------------------------------
CREATE TABLE carts (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT carts_token_hash_key UNIQUE (store_id, token_hash),
  CONSTRAINT carts_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$')
);
CREATE INDEX carts_idle_idx ON carts (updated_at);

-- `line_no` keeps the order lines were added in: the theme's `updates[]` field of
-- `cart_update` is by position in `cart.items` (theme-liquid, decision 2).
CREATE TABLE cart_lines (
  store_id uuid NOT NULL REFERENCES stores (id),
  cart_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  quantity integer NOT NULL,
  line_no bigint GENERATED ALWAYS AS IDENTITY,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, cart_id, variant_id),
  CONSTRAINT cart_lines_cart_fkey FOREIGN KEY (store_id, cart_id)
    REFERENCES carts (store_id, id) ON DELETE CASCADE,
  CONSTRAINT cart_lines_variant_fkey FOREIGN KEY (store_id, variant_id)
    REFERENCES catalog_variants (store_id, id) ON DELETE CASCADE,
  CONSTRAINT cart_lines_quantity_check CHECK (quantity BETWEEN 1 AND 1000)
);
CREATE INDEX cart_lines_order_idx ON cart_lines (store_id, cart_id, line_no);

-- ---------------------------------------------------------------------------
-- Row level security (spec 7.1).
-- ---------------------------------------------------------------------------
ALTER TABLE checkout_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON checkout_settings
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE delivery_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_zones FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON delivery_zones
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE coupons FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON coupons
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE coupon_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE coupon_redemptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON coupon_redemptions
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE carts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON carts
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The worker that sweeps idle carts lists the stores that have some with the
-- platform role, then deletes inside withStore (spec 7.1). Read only.
CREATE POLICY platform_read ON carts FOR SELECT TO arabfy_platform USING (true);

ALTER TABLE cart_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE cart_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cart_lines
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
