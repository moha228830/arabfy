-- Spec 18.8 (m24 part A, TAX-1 to TAX-9): the store's tax settings, the class of each product, and the order's frozen tax.
-- Runs as arabfy_migrator. Expand only: every column added has a default, every old order keeps tax zero (and is never recomputed).
--
--   store_tax_settings   one row per store: registered or not, the tax number, the rate, and what the rate applies to
--   product_tax_classes  a product's class when it is not the ordinary one (`exempt`); no row means `standard`
--   orders / order_lines the frozen copy of what the quote charged: rate, inclusive flag, tax per line and per charge, and the seller
--
-- The database says what no code may get around:
--   * total = subtotal - discount + delivery + cod_fee + tax_added, for every row (tax_added is the tax when prices are exclusive, else 0);
--   * tax = tax of the lines + tax on delivery + tax on the cash fee; an order of a store that was not registered carries no tax;
--   * the lines' taxes add up to the order's tax of its lines, and their discount shares to the order's discount (at commit);
--   * none of it changes after the order is made.

CREATE TABLE store_tax_settings (
  store_id uuid PRIMARY KEY REFERENCES stores (id),
  registered boolean NOT NULL DEFAULT false,
  country text,
  tax_number text NOT NULL DEFAULT '',
  rate text NOT NULL DEFAULT '15',
  prices_include_tax boolean NOT NULL DEFAULT true,
  tax_shipping boolean NOT NULL DEFAULT true,
  tax_cod_fee boolean NOT NULL DEFAULT true,
  seller_name_ar text NOT NULL DEFAULT '',
  seller_name_en text NOT NULL DEFAULT '',
  seller_address_ar text NOT NULL DEFAULT '',
  seller_address_en text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_tax_settings_country_check CHECK (country IS NULL OR country IN ('SA', 'EG')),
  CONSTRAINT store_tax_settings_rate_check CHECK (rate ~ '^(100(\.0{1,2})?|[0-9]{1,2}(\.[0-9]{1,2})?)$'),
  CONSTRAINT store_tax_settings_number_check CHECK (
    tax_number = '' OR (country = 'SA' AND tax_number ~ '^3[0-9]{13}3$') OR (country = 'EG' AND tax_number ~ '^[0-9]{9}$')),
  CONSTRAINT store_tax_settings_registered_check CHECK (
    NOT registered OR (country IS NOT NULL AND tax_number <> '' AND btrim(seller_name_ar) <> '' AND btrim(seller_address_ar) <> '')),
  CONSTRAINT store_tax_settings_text_check CHECK (
    char_length(seller_name_ar) <= 300 AND char_length(seller_name_en) <= 300 AND char_length(seller_address_ar) <= 300 AND char_length(seller_address_en) <= 300)
);
ALTER TABLE store_tax_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_tax_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON store_tax_settings USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

CREATE TABLE product_tax_classes (
  store_id uuid NOT NULL REFERENCES stores (id),
  product_id uuid NOT NULL,
  tax_class text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, product_id),
  FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE,
  CONSTRAINT product_tax_classes_class_check CHECK (tax_class IN ('standard', 'exempt'))
);
ALTER TABLE product_tax_classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_tax_classes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON product_tax_classes USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- The frozen tax of an order.
ALTER TABLE orders
  ADD COLUMN tax_registered boolean NOT NULL DEFAULT false,
  ADD COLUMN tax_rate text NOT NULL DEFAULT '0',
  ADD COLUMN tax_inclusive boolean NOT NULL DEFAULT true,
  ADD COLUMN tax_lines_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_delivery_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_cod_fee_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_added_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_country text NOT NULL DEFAULT '',
  ADD COLUMN tax_number text NOT NULL DEFAULT '',
  ADD COLUMN seller_name_ar text NOT NULL DEFAULT '',
  ADD COLUMN seller_name_en text NOT NULL DEFAULT '',
  ADD COLUMN seller_address_ar text NOT NULL DEFAULT '',
  ADD COLUMN seller_address_en text NOT NULL DEFAULT '';

ALTER TABLE order_lines
  ADD COLUMN discount_share_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN taxable_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_exempt boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT order_lines_tax_check CHECK (discount_share_minor >= 0 AND taxable_minor >= 0 AND tax_minor >= 0 AND tax_minor <= taxable_minor);

-- The total now carries the tax that exclusive prices add. Strictly stronger on the new columns, identical on every old row (tax zero).
ALTER TABLE orders DROP CONSTRAINT orders_money_check;
ALTER TABLE orders ADD CONSTRAINT orders_money_check CHECK (
  subtotal_minor >= 0 AND discount_minor >= 0 AND delivery_minor >= 0 AND cod_fee_minor >= 0 AND total_minor >= 0 AND tax_added_minor >= 0
  AND total_minor = subtotal_minor - discount_minor + delivery_minor + cod_fee_minor + tax_added_minor
);
ALTER TABLE orders ADD CONSTRAINT orders_tax_check CHECK (
  tax_lines_minor >= 0 AND tax_delivery_minor >= 0 AND tax_cod_fee_minor >= 0
  AND tax_minor = tax_lines_minor + tax_delivery_minor + tax_cod_fee_minor
  AND tax_added_minor = CASE WHEN tax_inclusive THEN 0 ELSE tax_minor END
  AND tax_minor <= total_minor
  AND (tax_registered OR (tax_minor = 0 AND tax_rate = '0' AND tax_number = ''))
  AND (NOT tax_registered OR (tax_number <> '' AND tax_country IN ('SA', 'EG') AND tax_rate ~ '^(100(\.0{1,2})?|[0-9]{1,2}(\.[0-9]{1,2})?)$'))
);

-- The lines' own taxes and discount shares add up to the order's, once all its lines are written (they follow the order row).
CREATE FUNCTION orders_tax_lines_check() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  taxes bigint;
  shares bigint;
BEGIN
  SELECT coalesce(sum(l.tax_minor), 0)::bigint, coalesce(sum(l.discount_share_minor), 0)::bigint INTO taxes, shares
    FROM public.order_lines l WHERE l.store_id = NEW.store_id AND l.order_id = NEW.id;
  IF taxes <> NEW.tax_lines_minor THEN
    RAISE EXCEPTION 'orders.tax_lines_mismatch: the taxes of the lines are not the order''s tax of its lines' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tax_registered AND shares <> NEW.discount_minor THEN
    RAISE EXCEPTION 'orders.tax_lines_mismatch: the lines'' shares of the discount are not the discount' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER orders_tax_lines_check AFTER INSERT ON orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orders_tax_lines_check();

-- The newest orders_guard_update (0104), whole, with the frozen tax added to what an order never changes.
CREATE OR REPLACE FUNCTION orders_guard_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  act text := coalesce(NULLIF(current_setting('app.order_action', true), ''), '');
  who_kind text := coalesce(NULLIF(current_setting('app.order_actor_kind', true), ''), '');
  who_id text := coalesce(NULLIF(current_setting('app.order_actor_id', true), ''), '');
  why text := coalesce(current_setting('app.order_reason', true), '');
  at timestamptz := public.orders_now();
  late boolean;
  t public.order_transitions%ROWTYPE;
  e_status text;
  e_fulfilment text;
  e_payment text;
  e_attempts integer;
  moved boolean;
  label text := coalesce(NULLIF(current_setting('app.order_label', true), ''), act);
  sd record;
  need_refund boolean;
  stock_choice boolean;
BEGIN
  IF NEW.store_id <> OLD.store_id OR NEW.id <> OLD.id OR NEW.number <> OLD.number OR NEW.channel <> OLD.channel
     OR NEW.payment_method <> OLD.payment_method OR NEW.currency <> OLD.currency OR NEW.phone <> OLD.phone
     OR NEW.subtotal_minor <> OLD.subtotal_minor OR NEW.discount_minor <> OLD.discount_minor
     OR NEW.delivery_minor <> OLD.delivery_minor OR NEW.cod_fee_minor <> OLD.cod_fee_minor OR NEW.total_minor <> OLD.total_minor
     OR NEW.tracking_token <> OLD.tracking_token OR NEW.created_at <> OLD.created_at OR NEW.confirm_deadline <> OLD.confirm_deadline
     OR NEW.placed_ip <> OLD.placed_ip OR NEW.zone_id IS DISTINCT FROM OLD.zone_id OR NEW.coupon_id IS DISTINCT FROM OLD.coupon_id
     OR NEW.tax_registered <> OLD.tax_registered OR NEW.tax_rate <> OLD.tax_rate OR NEW.tax_inclusive <> OLD.tax_inclusive
     OR NEW.tax_lines_minor <> OLD.tax_lines_minor OR NEW.tax_delivery_minor <> OLD.tax_delivery_minor OR NEW.tax_cod_fee_minor <> OLD.tax_cod_fee_minor
     OR NEW.tax_minor <> OLD.tax_minor OR NEW.tax_added_minor <> OLD.tax_added_minor OR NEW.tax_country <> OLD.tax_country OR NEW.tax_number <> OLD.tax_number
     OR NEW.seller_name_ar <> OLD.seller_name_ar OR NEW.seller_name_en <> OLD.seller_name_en OR NEW.seller_address_ar <> OLD.seller_address_ar OR NEW.seller_address_en <> OLD.seller_address_en THEN
    RAISE EXCEPTION 'orders.immutable: what an order was made with does not change' USING ERRCODE = 'check_violation';
  END IF;

  moved := NEW.status <> OLD.status OR NEW.fulfilment_status <> OLD.fulfilment_status
        OR NEW.payment_status <> OLD.payment_status OR NEW.delivery_attempts <> OLD.delivery_attempts;

  IF NOT moved THEN
    -- The refund and the choice to restock only come with a move that carries them.
    IF NEW.refund_minor IS DISTINCT FROM OLD.refund_minor OR NEW.refunded_at IS DISTINCT FROM OLD.refunded_at
       OR NEW.restocked <> OLD.restocked OR NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
       OR NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
      RAISE EXCEPTION 'orders.transition_refused: that is part of a move, not a change by itself' USING ERRCODE = 'check_violation';
    END IF;
    NEW.version := OLD.version + 1;
    NEW.updated_at := at;
    RETURN NEW;
  END IF;

  IF who_kind = '' OR who_id = '' THEN
    RAISE EXCEPTION 'orders.actor_missing: a change says who made it' USING ERRCODE = 'check_violation';
  END IF;
  late := OLD.status = 'completed' AND OLD.completed_at IS NOT NULL AND OLD.completed_at + interval '7 days' <= at;

  IF act = 'sync' THEN
    -- The order follows its shipments: nothing here is chosen, the rule says where the order goes.
    IF OLD.status NOT IN ('confirmed', 'completed') THEN
      RAISE EXCEPTION 'orders.transition_refused: sync is not allowed from %', OLD.status USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO sd FROM public.orders_shipments_derive(OLD.store_id, OLD.id);
    e_fulfilment := sd.out_fulfilment;
    e_attempts := sd.out_attempts;
    e_status := OLD.status;
    e_payment := OLD.payment_status;
    SELECT x.out_status, x.out_payment INTO e_status, e_payment FROM public.orders_derive(e_status, e_fulfilment, e_payment) x;
    IF late AND OLD.fulfilment_status = 'delivered' AND e_fulfilment <> 'delivered' THEN
      RAISE EXCEPTION 'orders.transition_refused: a delivery cannot be undone after the week' USING ERRCODE = 'check_violation';
    END IF;
    need_refund := e_payment = 'refunded' AND OLD.payment_status <> 'refunded';
    stock_choice := false;
  ELSE
    SELECT * INTO t FROM public.order_transitions tr
     WHERE tr.action = act
       AND OLD.status = ANY (tr.from_status)
       AND OLD.fulfilment_status = ANY (tr.from_fulfilment)
       AND OLD.payment_status = ANY (tr.from_payment)
       AND OLD.payment_method = ANY (tr.methods)
       AND (tr.attempts_below IS NULL OR OLD.delivery_attempts < tr.attempts_below)
       AND (NOT tr.not_late OR NOT late)
     ORDER BY tr.variant
     LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'orders.transition_refused: % is not allowed from %/%/%', act, OLD.status, OLD.fulfilment_status, OLD.payment_status
        USING ERRCODE = 'check_violation';
    END IF;

    e_status := coalesce(t.to_status, OLD.status);
    e_fulfilment := coalesce(t.to_fulfilment, OLD.fulfilment_status);
    e_payment := coalesce(t.to_payment, OLD.payment_status);
    e_attempts := OLD.delivery_attempts + t.attempts_delta;
    SELECT d.out_status, d.out_payment INTO e_status, e_payment FROM public.orders_derive(e_status, e_fulfilment, e_payment) d;
    need_refund := t.refund = 'required';
    stock_choice := t.stock = 'optional';
  END IF;
  IF NEW.status <> e_status OR NEW.fulfilment_status <> e_fulfilment OR NEW.payment_status <> e_payment OR NEW.delivery_attempts <> e_attempts THEN
    RAISE EXCEPTION 'orders.transition_mismatch: % leads to %/%/%, not to %/%/%', act, e_status, e_fulfilment, e_payment,
      NEW.status, NEW.fulfilment_status, NEW.payment_status USING ERRCODE = 'check_violation';
  END IF;

  -- The money back to the customer is ticked and recorded with its amount, or the move is refused.
  IF need_refund THEN
    IF OLD.refund_minor IS NOT NULL OR NEW.refund_minor IS DISTINCT FROM OLD.total_minor OR NEW.refunded_at IS NULL THEN
      RAISE EXCEPTION 'orders.refund_required: the merchant ticks that the money went back, with its amount' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.refund_minor IS DISTINCT FROM OLD.refund_minor OR NEW.refunded_at IS DISTINCT FROM OLD.refunded_at THEN
    RAISE EXCEPTION 'orders.refund_unexpected: this move does not refund' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT stock_choice AND NEW.restocked <> OLD.restocked THEN
    RAISE EXCEPTION 'orders.restock_unexpected: only a return after delivery chooses to restock' USING ERRCODE = 'check_violation';
  END IF;

  NEW.version := OLD.version + 1;
  NEW.updated_at := at;
  IF NEW.status = 'confirmed' AND OLD.confirmed_at IS NULL THEN NEW.confirmed_at := at; ELSE NEW.confirmed_at := OLD.confirmed_at; END IF;
  IF NEW.status = 'completed' AND OLD.status <> 'completed' THEN NEW.completed_at := at; ELSE NEW.completed_at := OLD.completed_at; END IF;

  IF NEW.status <> OLD.status THEN
    INSERT INTO public.order_status_history (store_id, order_id, at, actor_kind, actor_id, machine, from_status, to_status, action, reason)
    VALUES (NEW.store_id, NEW.id, at, who_kind, who_id, 'order', OLD.status, NEW.status, label, why);
  END IF;
  IF NEW.fulfilment_status <> OLD.fulfilment_status THEN
    INSERT INTO public.order_status_history (store_id, order_id, at, actor_kind, actor_id, machine, from_status, to_status, action, reason)
    VALUES (NEW.store_id, NEW.id, at, who_kind, who_id, 'fulfilment', OLD.fulfilment_status, NEW.fulfilment_status, label, why);
  END IF;
  IF NEW.payment_status <> OLD.payment_status THEN
    INSERT INTO public.order_status_history (store_id, order_id, at, actor_kind, actor_id, machine, from_status, to_status, action, reason)
    VALUES (NEW.store_id, NEW.id, at, who_kind, who_id, 'payment', OLD.payment_status, NEW.payment_status, label, why);
  END IF;
  IF NEW.status = 'returned' AND OLD.status <> 'returned' THEN
    INSERT INTO public.order_phone_returns (store_id, phone, returns, updated_at) VALUES (NEW.store_id, NEW.phone, 1, at)
      ON CONFLICT (store_id, phone) DO UPDATE SET returns = public.order_phone_returns.returns + 1, updated_at = at;
  END IF;
  RETURN NEW;
END
$$;
