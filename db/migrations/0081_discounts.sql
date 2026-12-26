-- Spec 18.6 (m23): one discount engine. A coupon becomes a discount: the old percent and fixed kinds keep their
-- columns and their meaning, and the table gains the other kinds (free delivery, buy X get Y), the conditions
-- (a floor on the subtotal and the quantity, first order only, a customer segment, a start day, a limit for one
-- customer), the scope (the whole order, some collections, some products), automatic discounts (no code) and
-- the way discounts combine. Every row that exists today stays what it was: no scope, no condition, one at a time.
--
-- Expand only: columns with defaults, a code that may now be empty (for an automatic discount), and two checks
-- widened under their own names (the old version only ever writes what the old checks allowed).
ALTER TABLE coupons
  ADD COLUMN title text NOT NULL DEFAULT '',
  ADD COLUMN automatic boolean NOT NULL DEFAULT false,
  ADD COLUMN active boolean NOT NULL DEFAULT true,
  ADD COLUMN combinable boolean NOT NULL DEFAULT false,
  ADD COLUMN starts_at timestamptz,
  ADD COLUMN min_subtotal bigint,
  ADD COLUMN min_quantity integer,
  ADD COLUMN first_order_only boolean NOT NULL DEFAULT false,
  ADD COLUMN segment_id uuid,
  ADD COLUMN per_customer_limit integer,
  ADD COLUMN scope text NOT NULL DEFAULT 'order',
  ADD COLUMN scope_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN buy_quantity integer,
  ADD COLUMN get_quantity integer,
  ADD COLUMN get_percent numeric(7, 4),
  -- How many uses are held now. Moved only by the usage triggers of the next migration, in one conditional UPDATE.
  ADD COLUMN used_count integer NOT NULL DEFAULT 0;

ALTER TABLE coupons ALTER COLUMN code DROP NOT NULL;

ALTER TABLE coupons
  DROP CONSTRAINT coupons_kind_check,
  DROP CONSTRAINT coupons_value_check,
  ADD CONSTRAINT coupons_kind_check CHECK (kind IN ('percent', 'fixed', 'free_shipping', 'buy_x_get_y')),
  ADD CONSTRAINT coupons_value_check CHECK (
    (kind = 'percent' AND percent IS NOT NULL AND percent > 0 AND percent <= 100 AND amount IS NULL AND buy_quantity IS NULL AND get_quantity IS NULL AND get_percent IS NULL)
    OR (kind = 'fixed' AND amount IS NOT NULL AND amount > 0 AND percent IS NULL AND buy_quantity IS NULL AND get_quantity IS NULL AND get_percent IS NULL)
    OR (kind = 'free_shipping' AND percent IS NULL AND amount IS NULL AND buy_quantity IS NULL AND get_quantity IS NULL AND get_percent IS NULL)
    OR (kind = 'buy_x_get_y' AND percent IS NULL AND amount IS NULL AND buy_quantity >= 1 AND get_quantity >= 1 AND get_percent > 0 AND get_percent <= 100)
  ),
  ADD CONSTRAINT coupons_code_present_check CHECK ((automatic AND code IS NULL) OR (NOT automatic AND code IS NOT NULL)),
  ADD CONSTRAINT coupons_title_check CHECK (char_length(title) <= 100),
  ADD CONSTRAINT coupons_scope_check CHECK (
    (scope = 'order' AND cardinality(scope_ids) = 0) OR (scope IN ('collections', 'products') AND cardinality(scope_ids) BETWEEN 1 AND 100)
  ),
  ADD CONSTRAINT coupons_conditions_check CHECK (
    (min_subtotal IS NULL OR min_subtotal >= 0) AND (min_quantity IS NULL OR min_quantity >= 1)
    AND (per_customer_limit IS NULL OR per_customer_limit >= 1) AND used_count >= 0
    AND (starts_at IS NULL OR expires_at IS NULL OR starts_at < expires_at)
  ),
  ADD CONSTRAINT coupons_segment_fkey FOREIGN KEY (store_id, segment_id) REFERENCES customer_segments (store_id, id) ON DELETE RESTRICT;

-- The automatic discounts a cart is offered are read by store and nothing else.
CREATE INDEX coupons_automatic_idx ON coupons (store_id, id) WHERE automatic AND active;
