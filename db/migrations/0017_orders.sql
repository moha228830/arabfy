-- m5 orders (spec 10.2 to 10.5; ORD-4 to ORD-17, ORD-21 to ORD-24, PLT-6).
-- Runs as arabfy_migrator. Backward-compatible by construction (spec 6): it only
-- adds tables, functions and triggers.
--
-- The rules of the three state machines live HERE, in the database, so no code
-- path can get around them (the order, the delivery and the payment each have
-- their own status, and a fourth fact, the number of delivery attempts):
--   * order_transitions is the one table of allowed moves. It is a copy of
--     src/modules/orders/domain/machines.ts, and test/orders/model.test.ts fails
--     when the two differ (and when either differs from docs/spec/order-model.py).
--   * a trigger refuses every change of a status that is not one row of that
--     table, computes what the change must produce (the derived rule included:
--     delivered plus collected IS completed, in the same statement) and refuses a
--     row that says anything else. No action named: no change.
--   * CHECK constraints hold the five invariants of spec 10.3 for every writer.
--   * every change of a status writes a history row, from the same trigger.
--   * the order number is a counter row per store, locked last; an insert whose
--     number is not the counter's value is refused, so no gap can be made.

-- ---------------------------------------------------------------------------
-- The merchant's order settings (spec 10.2): one row per store, defaults when absent.
-- ---------------------------------------------------------------------------
CREATE TABLE order_settings (
  store_id uuid PRIMARY KEY REFERENCES stores (id),
  confirm_timeout_hours smallint NOT NULL DEFAULT 24,
  line_quantity_cap integer NOT NULL DEFAULT 10,
  auto_confirm boolean NOT NULL DEFAULT false,
  manual_payment_instructions text NOT NULL DEFAULT '',
  whatsapp_button boolean NOT NULL DEFAULT false,
  whatsapp_number text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_settings_timeout_check CHECK (confirm_timeout_hours BETWEEN 6 AND 168),
  CONSTRAINT order_settings_cap_check CHECK (line_quantity_cap BETWEEN 1 AND 1000),
  CONSTRAINT order_settings_instructions_check CHECK (char_length(manual_payment_instructions) <= 2000),
  CONSTRAINT order_settings_whatsapp_check CHECK (whatsapp_number = '' OR whatsapp_number ~ '^\+[0-9]{8,15}$')
);

-- ---------------------------------------------------------------------------
-- The order number (ORD-17): a counter row per store, never a sequence, so a
-- rolled back order gives its number back and the numbers have no gap.
-- ---------------------------------------------------------------------------
CREATE TABLE order_counters (
  store_id uuid PRIMARY KEY REFERENCES stores (id),
  last_number bigint NOT NULL,
  CONSTRAINT order_counters_check CHECK (last_number >= 1001)
);

-- ---------------------------------------------------------------------------
-- The table of moves (spec 10.3). Each row: an action, the states it may start
-- from, and what it does. `variant` tells apart the rows of one action that
-- differ in condition (a payment that is pending or collected). NULL in a to_*
-- column leaves the status as it is. Not a tenant table: it is the same for all.
-- ---------------------------------------------------------------------------
CREATE TABLE order_transitions (
  action text NOT NULL,
  variant text NOT NULL,
  from_status text[] NOT NULL,
  from_fulfilment text[] NOT NULL,
  from_payment text[] NOT NULL,
  methods text[] NOT NULL,
  attempts_below smallint,
  not_late boolean NOT NULL,
  to_status text,
  to_fulfilment text,
  to_payment text,
  attempts_delta smallint NOT NULL,
  refund text NOT NULL,
  stock text NOT NULL,
  coupon boolean NOT NULL,
  PRIMARY KEY (action, variant),
  CONSTRAINT order_transitions_refund_check CHECK (refund IN ('none', 'required')),
  CONSTRAINT order_transitions_stock_check CHECK (stock IN ('none', 'release', 'optional'))
);

INSERT INTO order_transitions
  (action, variant, from_status, from_fulfilment, from_payment, methods, attempts_below, not_late,
   to_status, to_fulfilment, to_payment, attempts_delta, refund, stock, coupon)
VALUES
  ('confirm', 'any', '{pending_confirmation}', '{unfulfilled}', '{pending}', '{cod,manual}', NULL, false,
   'confirmed', NULL, NULL, 0, 'none', 'none', false),
  ('reject', 'any', '{pending_confirmation}', '{unfulfilled}', '{pending}', '{cod,manual}', NULL, false,
   'rejected', NULL, 'voided', 0, 'none', 'release', true),
  ('expire', 'any', '{pending_confirmation}', '{unfulfilled}', '{pending}', '{cod,manual}', NULL, false,
   'expired', NULL, 'voided', 0, 'none', 'release', true),
  ('cancel', 'void', '{confirmed}', '{unfulfilled,preparing}', '{pending}', '{cod,manual}', NULL, false,
   'cancelled', NULL, 'voided', 0, 'none', 'release', true),
  ('cancel', 'refund', '{confirmed}', '{unfulfilled,preparing}', '{collected}', '{cod,manual}', NULL, false,
   'cancelled', NULL, 'refunded', 0, 'required', 'release', true),
  ('prepare', 'any', '{confirmed}', '{unfulfilled}', '{pending,collected}', '{cod,manual}', NULL, false,
   NULL, 'preparing', NULL, 0, 'none', 'none', false),
  ('ship', 'any', '{confirmed}', '{unfulfilled,preparing}', '{pending,collected}', '{cod,manual}', NULL, false,
   NULL, 'out_for_delivery', NULL, 1, 'none', 'none', false),
  ('deliver', 'any', '{confirmed}', '{out_for_delivery}', '{pending,collected}', '{cod,manual}', NULL, false,
   NULL, 'delivered', NULL, 0, 'none', 'none', false),
  ('fail', 'any', '{confirmed}', '{out_for_delivery}', '{pending,collected}', '{cod,manual}', NULL, false,
   NULL, 'delivery_failed', NULL, 0, 'none', 'none', false),
  ('retry', 'any', '{confirmed}', '{delivery_failed}', '{pending,collected}', '{cod,manual}', 3, false,
   NULL, 'out_for_delivery', NULL, 1, 'none', 'none', false),
  ('back', 'void', '{confirmed}', '{delivery_failed}', '{pending}', '{cod,manual}', NULL, false,
   NULL, 'returned_to_merchant', NULL, 0, 'none', 'release', false),
  ('back', 'refund', '{confirmed}', '{delivery_failed}', '{collected}', '{cod,manual}', NULL, false,
   NULL, 'returned_to_merchant', NULL, 0, 'required', 'release', false),
  ('collect', 'manual', '{confirmed}', '{unfulfilled,preparing,out_for_delivery,delivery_failed,delivered}', '{pending}', '{manual}', NULL, false,
   NULL, NULL, 'collected', 0, 'none', 'none', false),
  ('collect', 'cod', '{confirmed}', '{delivered}', '{pending}', '{cod}', NULL, false,
   NULL, NULL, 'collected', 0, 'none', 'none', false),
  ('fix_uncollect', 'any', '{confirmed,completed}', '{unfulfilled,preparing,out_for_delivery,delivery_failed,delivered}', '{collected}', '{cod,manual}', NULL, true,
   NULL, NULL, 'pending', 0, 'none', 'none', false),
  ('fix_undeliver', 'manual', '{confirmed,completed}', '{delivered}', '{pending,collected}', '{manual}', NULL, true,
   NULL, 'out_for_delivery', NULL, 0, 'none', 'none', false),
  ('fix_undeliver', 'cod', '{confirmed,completed}', '{delivered}', '{pending}', '{cod}', NULL, true,
   NULL, 'out_for_delivery', NULL, 0, 'none', 'none', false),
  ('return_after', 'any', '{completed}', '{delivered}', '{collected}', '{cod,manual}', NULL, false,
   'returned', NULL, 'refunded', 0, 'required', 'optional', false);

-- ---------------------------------------------------------------------------
-- Orders. Prices, titles and the shopper's details are copied in: an order never
-- changes because a product did.
-- ---------------------------------------------------------------------------
CREATE TABLE orders (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  number bigint NOT NULL,
  -- PLT-6: where the order came from. NOT NULL, no default: an order without a channel is refused.
  channel text NOT NULL,
  status text NOT NULL,
  fulfilment_status text NOT NULL,
  payment_status text NOT NULL,
  payment_method text NOT NULL,
  delivery_attempts smallint NOT NULL DEFAULT 0,
  currency text NOT NULL,
  subtotal_minor bigint NOT NULL,
  discount_minor bigint NOT NULL,
  delivery_minor bigint NOT NULL,
  cod_fee_minor bigint NOT NULL,
  total_minor bigint NOT NULL,
  -- Owned by checkout (migration 0016): plain ids, no foreign key across modules.
  zone_id uuid,
  coupon_id uuid,
  phone text NOT NULL,
  contact_name text NOT NULL,
  contact_email text NOT NULL DEFAULT '',
  language text NOT NULL,
  placed_ip text NOT NULL,
  tracking_token text NOT NULL,
  courier_name text NOT NULL DEFAULT '',
  courier_tracking text NOT NULL DEFAULT '',
  confirm_deadline timestamptz NOT NULL,
  confirmed_at timestamptz,
  completed_at timestamptz,
  refund_minor bigint,
  refunded_at timestamptz,
  restocked boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT orders_number_key UNIQUE (store_id, number),
  CONSTRAINT orders_tracking_key UNIQUE (store_id, tracking_token),
  CONSTRAINT orders_channel_check CHECK (channel IN ('online_store')),
  CONSTRAINT orders_status_check CHECK (status IN ('pending_confirmation', 'confirmed', 'completed', 'rejected', 'expired', 'cancelled', 'returned')),
  CONSTRAINT orders_fulfilment_check CHECK (fulfilment_status IN ('unfulfilled', 'preparing', 'out_for_delivery', 'delivered', 'delivery_failed', 'returned_to_merchant')),
  CONSTRAINT orders_payment_check CHECK (payment_status IN ('pending', 'collected', 'voided', 'refunded')),
  CONSTRAINT orders_method_check CHECK (payment_method IN ('cod', 'manual')),
  CONSTRAINT orders_language_check CHECK (language IN ('ar', 'en')),
  CONSTRAINT orders_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT orders_phone_check CHECK (phone ~ '^\+[0-9]{8,15}$'),
  CONSTRAINT orders_text_check CHECK (btrim(contact_name) <> '' AND char_length(contact_name) <= 120 AND char_length(contact_email) <= 254
    AND char_length(courier_name) <= 120 AND char_length(courier_tracking) <= 120),
  CONSTRAINT orders_money_check CHECK (
    subtotal_minor >= 0 AND discount_minor >= 0 AND delivery_minor >= 0 AND cod_fee_minor >= 0 AND total_minor >= 0
    AND total_minor = subtotal_minor - discount_minor + delivery_minor + cod_fee_minor
  ),
  CONSTRAINT orders_version_check CHECK (version >= 1),
  -- The five invariants of spec 10.3, for every writer:
  -- (1) an order that ended has no live payment;
  CONSTRAINT orders_inv_terminal_check CHECK (status NOT IN ('rejected', 'expired', 'cancelled', 'returned') OR payment_status IN ('voided', 'refunded')),
  -- (2) completed is exactly delivered plus collected (the derived rule: nobody presses it);
  CONSTRAINT orders_inv_completed_check CHECK ((status = 'completed') = (fulfilment_status = 'delivered' AND payment_status = 'collected' AND status IN ('confirmed', 'completed'))),
  -- (3) cash on delivery is collected only once delivered;
  CONSTRAINT orders_inv_cod_check CHECK (payment_method <> 'cod' OR payment_status <> 'collected' OR fulfilment_status = 'delivered'),
  -- (4) an order waiting for confirmation has not moved;
  CONSTRAINT orders_inv_pending_check CHECK (status <> 'pending_confirmation' OR (fulfilment_status = 'unfulfilled' AND payment_status = 'pending')),
  -- (5) at most three delivery attempts.
  CONSTRAINT orders_inv_attempts_check CHECK (delivery_attempts BETWEEN 0 AND 3),
  -- The attempts follow where the package is: none before it left, at least one once it did. This keeps
  -- a state the machine cannot reach (and `ship` past the third attempt with it) out of the table.
  CONSTRAINT orders_inv_attempts_match_check CHECK (
    CASE WHEN fulfilment_status IN ('unfulfilled', 'preparing') THEN delivery_attempts = 0 ELSE delivery_attempts >= 1 END),
  -- And what follows from the derived rule: a package back with the merchant is a returned order,
  -- a live order holds money that is pending or collected, and a void or refund belongs to an ended order.
  CONSTRAINT orders_inv_returned_check CHECK (fulfilment_status <> 'returned_to_merchant' OR status = 'returned'),
  CONSTRAINT orders_inv_live_check CHECK (status NOT IN ('confirmed', 'completed') OR payment_status IN ('pending', 'collected')),
  CONSTRAINT orders_inv_ended_check CHECK (payment_status NOT IN ('voided', 'refunded') OR status IN ('rejected', 'expired', 'cancelled', 'returned')),
  -- A refund is a recorded fact with the amount: refunded money and its record go together.
  CONSTRAINT orders_refund_check CHECK ((payment_status = 'refunded') = (refund_minor IS NOT NULL)
    AND (refund_minor IS NULL OR (refund_minor = total_minor AND refunded_at IS NOT NULL)))
);
CREATE INDEX orders_phone_idx ON orders (store_id, phone, status);
CREATE INDEX orders_ip_idx ON orders (store_id, placed_ip, created_at);
CREATE INDEX orders_list_idx ON orders (store_id, created_at DESC, id);
CREATE INDEX orders_due_idx ON orders (confirm_deadline) WHERE status = 'pending_confirmation';

CREATE TABLE order_lines (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  position smallint NOT NULL,
  -- The catalog's ids, kept as plain values: a variant deleted later must not touch an order.
  variant_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity integer NOT NULL,
  unit_price_minor bigint NOT NULL,
  line_total_minor bigint NOT NULL,
  title_ar text NOT NULL,
  title_en text NOT NULL,
  variant_title_ar text NOT NULL,
  variant_title_en text NOT NULL,
  sku text,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT order_lines_position_key UNIQUE (store_id, order_id, position),
  CONSTRAINT order_lines_quantity_check CHECK (quantity BETWEEN 1 AND 1000),
  CONSTRAINT order_lines_money_check CHECK (unit_price_minor >= 0 AND line_total_minor = unit_price_minor * quantity)
);
CREATE INDEX order_lines_order_idx ON order_lines (store_id, order_id, position);

CREATE TABLE order_addresses (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  city text NOT NULL,
  line1 text NOT NULL,
  line2 text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, order_id),
  FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT order_addresses_check CHECK (btrim(city) <> '' AND btrim(line1) <> ''
    AND char_length(city) <= 120 AND char_length(line1) <= 300 AND char_length(line2) <= 300 AND char_length(notes) <= 1000)
);

-- Who changed what, and why (ORD-8). One row per status that moved. Written by
-- the trigger below, never by the application; nobody can edit or delete it.
CREATE TABLE order_status_history (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- The order rows were written in: two moves in the same instant (or one test clock) still read back in order.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  order_id uuid NOT NULL,
  at timestamptz NOT NULL,
  actor_kind text NOT NULL,
  actor_id text NOT NULL,
  machine text NOT NULL,
  from_status text,
  to_status text NOT NULL,
  action text NOT NULL,
  reason text NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT order_status_history_machine_check CHECK (machine IN ('order', 'fulfilment', 'payment')),
  CONSTRAINT order_status_history_actor_check CHECK (btrim(actor_kind) <> '' AND btrim(actor_id) <> '')
);
CREATE INDEX order_status_history_order_idx ON order_status_history (store_id, order_id, at, seq);

-- The key that stops a second click making a second order (ORD-4, ORD-15). The
-- scope is the store, the checkout session and the key; the row is written first,
-- so a second request waits for the first and takes its answer.
CREATE TABLE order_idempotency (
  store_id uuid NOT NULL REFERENCES stores (id),
  checkout_session text NOT NULL,
  idem_key text NOT NULL,
  request_hash text NOT NULL,
  response jsonb,
  order_id uuid,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, checkout_session, idem_key),
  FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT order_idempotency_text_check CHECK (char_length(checkout_session) BETWEEN 1 AND 200 AND char_length(idem_key) BETWEEN 1 AND 255),
  CONSTRAINT order_idempotency_expiry_check CHECK (expires_at > created_at)
);
CREATE INDEX order_idempotency_expiry_idx ON order_idempotency (expires_at);

CREATE TABLE order_blocklist (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  phone text NOT NULL,
  reason text NOT NULL DEFAULT '',
  created_by_kind text NOT NULL,
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT order_blocklist_phone_key UNIQUE (store_id, phone),
  CONSTRAINT order_blocklist_check CHECK (phone ~ '^\+[0-9]{8,15}$' AND char_length(reason) <= 300)
);

-- How many returned orders a number has had (spec 10.2): the warning at the next order and the auto-confirm rule.
CREATE TABLE order_phone_returns (
  store_id uuid NOT NULL REFERENCES stores (id),
  phone text NOT NULL,
  returns integer NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, phone),
  CONSTRAINT order_phone_returns_check CHECK (returns >= 1)
);

-- Wrong guesses at the tracking page (ORD-20), counted per address and per order number.
CREATE TABLE order_tracking_failures (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  subject text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id)
);
CREATE INDEX order_tracking_failures_idx ON order_tracking_failures (store_id, subject, at);

-- ---------------------------------------------------------------------------
-- Row level security on every tenant table above (spec 7.1).
-- ---------------------------------------------------------------------------
ALTER TABLE order_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_settings
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE order_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_counters
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON orders
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The worker that expires orders enumerates, across stores, the orders waiting for
-- confirmation, and sees four columns of them and nothing else.
REVOKE SELECT ON orders FROM arabfy_platform;
GRANT SELECT (store_id, id, status, confirm_deadline) ON orders TO arabfy_platform;
CREATE POLICY platform_read ON orders FOR SELECT TO arabfy_platform USING (status = 'pending_confirmation');

ALTER TABLE order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_lines
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE order_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_addresses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_addresses
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE order_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_status_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_status_history
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE order_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_idempotency FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_idempotency
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE order_blocklist ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_blocklist FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_blocklist
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE order_phone_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_phone_returns FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_phone_returns
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE order_tracking_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_tracking_failures FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_tracking_failures
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- What nobody may rewrite: the table of moves, the history, and the lines of an order. An order is never deleted.
REVOKE INSERT, UPDATE, DELETE ON order_transitions FROM arabfy_app, arabfy_platform;
REVOKE UPDATE, DELETE ON order_status_history FROM arabfy_app;
REVOKE UPDATE, DELETE ON order_lines FROM arabfy_app;
REVOKE DELETE ON orders FROM arabfy_app;
REVOKE DELETE ON order_addresses FROM arabfy_app;
REVOKE DELETE, UPDATE ON order_counters FROM arabfy_app;
GRANT UPDATE (last_number) ON order_counters TO arabfy_app;

-- ---------------------------------------------------------------------------
-- The time of a change: the transaction's own (the caller's clock), else now().
-- ---------------------------------------------------------------------------
CREATE FUNCTION orders_now() RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(NULLIF(current_setting('app.store_at', true), '')::timestamptz, now())
$$;

-- The derived rule of spec 10.3 (the same as `derive` in docs/spec/order-model.py).
-- A confirmed or completed order is completed when delivered and collected, a
-- returned package makes it returned (the money voided, or refunded if it was
-- collected), and otherwise it is confirmed.
CREATE FUNCTION orders_derive(p_status text, p_fulfilment text, p_payment text, OUT out_status text, OUT out_payment text)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
BEGIN
  out_status := p_status;
  out_payment := p_payment;
  IF p_status IN ('confirmed', 'completed') THEN
    IF p_fulfilment = 'returned_to_merchant' THEN
      IF p_payment NOT IN ('pending', 'collected') THEN
        RAISE EXCEPTION 'orders.derive_invalid: a returned package with money that is neither pending nor collected' USING ERRCODE = 'check_violation';
      END IF;
      out_status := 'returned';
      out_payment := CASE WHEN p_payment = 'collected' THEN 'refunded' ELSE 'voided' END;
    ELSIF p_fulfilment = 'delivered' AND p_payment = 'collected' THEN
      out_status := 'completed';
    ELSE
      out_status := 'confirmed';
    END IF;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- A new order starts where every order starts, takes the number the counter
-- holds (locked by this very transaction), and is written to the history.
-- ---------------------------------------------------------------------------
CREATE FUNCTION orders_guard_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  counter bigint;
BEGIN
  IF NEW.status <> 'pending_confirmation' OR NEW.fulfilment_status <> 'unfulfilled' OR NEW.payment_status <> 'pending'
     OR NEW.delivery_attempts <> 0 OR NEW.version <> 1 OR NEW.refund_minor IS NOT NULL OR NEW.restocked THEN
    RAISE EXCEPTION 'orders.initial_state: an order is born waiting for confirmation, unfulfilled, unpaid' USING ERRCODE = 'check_violation';
  END IF;
  SELECT c.last_number INTO counter FROM public.order_counters c WHERE c.store_id = NEW.store_id;
  IF counter IS NULL OR NEW.number <> counter THEN
    RAISE EXCEPTION 'orders.number_invalid: the number is the counter''s, taken in this transaction' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.confirm_deadline <= NEW.created_at THEN
    RAISE EXCEPTION 'orders.deadline_invalid: the time to confirm ends after the order is made' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION orders_after_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  who_kind text := coalesce(NULLIF(current_setting('app.order_actor_kind', true), ''), '');
  who_id text := coalesce(NULLIF(current_setting('app.order_actor_id', true), ''), '');
BEGIN
  IF who_kind = '' OR who_id = '' THEN
    RAISE EXCEPTION 'orders.actor_missing: a change says who made it' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.order_status_history (store_id, order_id, at, actor_kind, actor_id, machine, from_status, to_status, action, reason)
  VALUES (NEW.store_id, NEW.id, NEW.created_at, who_kind, who_id, 'order', NULL, NEW.status, 'create', '');
  RETURN NULL;
END
$$;

-- The lines of an order add up to its subtotal, and it has at least one: checked at
-- the end of the transaction, when the lines are in.
CREATE FUNCTION orders_check_lines() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  lines_total numeric;
  lines_count integer;
BEGIN
  SELECT coalesce(sum(l.line_total_minor), 0), count(*) INTO lines_total, lines_count
    FROM public.order_lines l WHERE l.store_id = NEW.store_id AND l.order_id = NEW.id;
  IF lines_count = 0 OR lines_total <> NEW.subtotal_minor THEN
    RAISE EXCEPTION 'orders.lines_invalid: an order has lines and they add up to its subtotal' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------------------
-- Every change of a status is one row of order_transitions (ORD-5). The
-- application names the action in app.order_action; the trigger finds the row
-- that fits the order as it is NOW (the row is locked by this very update),
-- computes the result, derived rule included, and refuses a row that says
-- anything else. A change with no action, or no row, is refused and nothing moves.
-- ---------------------------------------------------------------------------
CREATE FUNCTION orders_guard_update() RETURNS trigger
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
BEGIN
  IF NEW.store_id <> OLD.store_id OR NEW.id <> OLD.id OR NEW.number <> OLD.number OR NEW.channel <> OLD.channel
     OR NEW.payment_method <> OLD.payment_method OR NEW.currency <> OLD.currency OR NEW.phone <> OLD.phone
     OR NEW.subtotal_minor <> OLD.subtotal_minor OR NEW.discount_minor <> OLD.discount_minor
     OR NEW.delivery_minor <> OLD.delivery_minor OR NEW.cod_fee_minor <> OLD.cod_fee_minor OR NEW.total_minor <> OLD.total_minor
     OR NEW.tracking_token <> OLD.tracking_token OR NEW.created_at <> OLD.created_at OR NEW.confirm_deadline <> OLD.confirm_deadline
     OR NEW.placed_ip <> OLD.placed_ip OR NEW.zone_id IS DISTINCT FROM OLD.zone_id OR NEW.coupon_id IS DISTINCT FROM OLD.coupon_id THEN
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
  IF NEW.status <> e_status OR NEW.fulfilment_status <> e_fulfilment OR NEW.payment_status <> e_payment OR NEW.delivery_attempts <> e_attempts THEN
    RAISE EXCEPTION 'orders.transition_mismatch: % leads to %/%/%, not to %/%/%', act, e_status, e_fulfilment, e_payment,
      NEW.status, NEW.fulfilment_status, NEW.payment_status USING ERRCODE = 'check_violation';
  END IF;

  -- The money back to the customer is ticked and recorded with its amount, or the move is refused.
  IF t.refund = 'required' THEN
    IF OLD.refund_minor IS NOT NULL OR NEW.refund_minor IS DISTINCT FROM OLD.total_minor OR NEW.refunded_at IS NULL THEN
      RAISE EXCEPTION 'orders.refund_required: the merchant ticks that the money went back, with its amount' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.refund_minor IS DISTINCT FROM OLD.refund_minor OR NEW.refunded_at IS DISTINCT FROM OLD.refunded_at THEN
    RAISE EXCEPTION 'orders.refund_unexpected: this move does not refund' USING ERRCODE = 'check_violation';
  END IF;
  IF t.stock <> 'optional' AND NEW.restocked <> OLD.restocked THEN
    RAISE EXCEPTION 'orders.restock_unexpected: only a return after delivery chooses to restock' USING ERRCODE = 'check_violation';
  END IF;

  NEW.version := OLD.version + 1;
  NEW.updated_at := at;
  IF NEW.status = 'confirmed' AND OLD.confirmed_at IS NULL THEN NEW.confirmed_at := at; ELSE NEW.confirmed_at := OLD.confirmed_at; END IF;
  IF NEW.status = 'completed' AND OLD.status <> 'completed' THEN NEW.completed_at := at; ELSE NEW.completed_at := OLD.completed_at; END IF;

  IF NEW.status <> OLD.status THEN
    INSERT INTO public.order_status_history (store_id, order_id, at, actor_kind, actor_id, machine, from_status, to_status, action, reason)
    VALUES (NEW.store_id, NEW.id, at, who_kind, who_id, 'order', OLD.status, NEW.status, act, why);
  END IF;
  IF NEW.fulfilment_status <> OLD.fulfilment_status THEN
    INSERT INTO public.order_status_history (store_id, order_id, at, actor_kind, actor_id, machine, from_status, to_status, action, reason)
    VALUES (NEW.store_id, NEW.id, at, who_kind, who_id, 'fulfilment', OLD.fulfilment_status, NEW.fulfilment_status, act, why);
  END IF;
  IF NEW.payment_status <> OLD.payment_status THEN
    INSERT INTO public.order_status_history (store_id, order_id, at, actor_kind, actor_id, machine, from_status, to_status, action, reason)
    VALUES (NEW.store_id, NEW.id, at, who_kind, who_id, 'payment', OLD.payment_status, NEW.payment_status, act, why);
  END IF;
  IF NEW.status = 'returned' AND OLD.status <> 'returned' THEN
    INSERT INTO public.order_phone_returns (store_id, phone, returns, updated_at) VALUES (NEW.store_id, NEW.phone, 1, at)
      ON CONFLICT (store_id, phone) DO UPDATE SET returns = public.order_phone_returns.returns + 1, updated_at = at;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER orders_guard_insert BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION orders_guard_insert();
CREATE TRIGGER orders_after_insert AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION orders_after_insert();
CREATE TRIGGER orders_guard_update BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION orders_guard_update();
CREATE CONSTRAINT TRIGGER orders_check_lines AFTER INSERT ON orders DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION orders_check_lines();

GRANT EXECUTE ON FUNCTION orders_now(), orders_derive(text, text, text) TO arabfy_app, arabfy_platform;
