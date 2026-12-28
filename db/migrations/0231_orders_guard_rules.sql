-- Spec 10.3 (ORD-5), 18.15: the orders update guard, one trigger function per rule. Until now orders_guard_update()
-- held every rule and each migration that added one copied the whole function (0104, 0140, 0213): one missed line
-- dropped a rule with nothing to say so. Behaviour, error codes and messages are unchanged.
-- Postgres fires BEFORE UPDATE triggers in the order of their names: orders_aa_offer_rewards_guard (0230), then the
-- snapshot guards (orders_guard_*) and the stamp (orders_guard_update), then orders_rule_10 .. orders_rule_90 in the
-- old function's own order. A new rule is a new function and a new trigger, numbered where it belongs. None of them
-- runs for an erasure (0026). The file is one transaction, so the orders are never without their guard.

DROP TRIGGER orders_guard_update ON orders;
DROP FUNCTION orders_guard_update();

-- The row of order_transitions that fits the order as it is now, or, for sync, what its shipments say (0104):
-- where the move leads, and what it asks of the refund and the restock. Refuses a move that does not exist.
CREATE FUNCTION orders_expected_move(o orders, OUT status text, OUT fulfilment text, OUT payment text, OUT attempts integer,
  OUT need_refund boolean, OUT stock_choice boolean)
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  act text := coalesce(NULLIF(current_setting('app.order_action', true), ''), '');
  late boolean := o.status = 'completed' AND o.completed_at IS NOT NULL AND o.completed_at + interval '7 days' <= public.orders_now();
  t public.order_transitions%ROWTYPE;
  sd record;
BEGIN
  IF act = 'sync' THEN
    -- The order follows its shipments: nothing here is chosen, the rule says where the order goes.
    IF o.status NOT IN ('confirmed', 'completed') THEN
      RAISE EXCEPTION 'orders.transition_refused: sync is not allowed from %', o.status USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO sd FROM public.orders_shipments_derive(o.store_id, o.id);
    fulfilment := sd.out_fulfilment;
    attempts := sd.out_attempts;
    SELECT x.out_status, x.out_payment INTO status, payment FROM public.orders_derive(o.status, fulfilment, o.payment_status) x;
    IF late AND o.fulfilment_status = 'delivered' AND fulfilment <> 'delivered' THEN
      RAISE EXCEPTION 'orders.transition_refused: a delivery cannot be undone after the week' USING ERRCODE = 'check_violation';
    END IF;
    need_refund := payment = 'refunded' AND o.payment_status <> 'refunded';
    stock_choice := false;
  ELSE
    SELECT * INTO t FROM public.order_transitions tr
     WHERE tr.action = act
       AND o.status = ANY (tr.from_status)
       AND o.fulfilment_status = ANY (tr.from_fulfilment)
       AND o.payment_status = ANY (tr.from_payment)
       AND o.payment_method = ANY (tr.methods)
       AND (tr.attempts_below IS NULL OR o.delivery_attempts < tr.attempts_below)
       AND (NOT tr.not_late OR NOT late)
     ORDER BY tr.variant
     LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'orders.transition_refused: % is not allowed from %/%/%', act, o.status, o.fulfilment_status, o.payment_status
        USING ERRCODE = 'check_violation';
    END IF;
    fulfilment := coalesce(t.to_fulfilment, o.fulfilment_status);
    attempts := o.delivery_attempts + t.attempts_delta;
    SELECT d.out_status, d.out_payment INTO status, payment
      FROM public.orders_derive(coalesce(t.to_status, o.status), fulfilment, coalesce(t.to_payment, o.payment_status)) d;
    need_refund := t.refund = 'required';
    stock_choice := t.stock = 'optional';
  END IF;
END
$$;
GRANT EXECUTE ON FUNCTION orders_expected_move(orders) TO arabfy_app, arabfy_platform;

-- 10: what an order was made with does not change. The one exception (m27 B, spec 18.15): under app.order_action =
-- 'offer_add', for a cash order nothing was collected for, that has not moved and is still waiting or confirmed, the
-- money of the lines may GROW with the line inserted in the same transaction.
CREATE FUNCTION orders_rule_immutable() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  offer_add boolean;
BEGIN
  offer_add := coalesce(current_setting('app.order_action', true), '') = 'offer_add'
    AND OLD.payment_method = 'cod' AND OLD.payment_status = 'pending' AND NEW.payment_status = 'pending'
    AND OLD.fulfilment_status = 'unfulfilled' AND NEW.fulfilment_status = 'unfulfilled'
    AND OLD.status IN ('pending_confirmation', 'confirmed') AND NEW.status = OLD.status
    AND NEW.delivery_attempts = OLD.delivery_attempts
    AND NEW.subtotal_minor >= OLD.subtotal_minor AND NEW.total_minor >= OLD.total_minor;
  IF NEW.store_id <> OLD.store_id OR NEW.id <> OLD.id OR NEW.number <> OLD.number OR NEW.channel <> OLD.channel
     OR NEW.payment_method <> OLD.payment_method OR NEW.currency <> OLD.currency OR NEW.phone <> OLD.phone
     OR (NOT offer_add AND (NEW.subtotal_minor <> OLD.subtotal_minor OR NEW.discount_minor <> OLD.discount_minor OR NEW.total_minor <> OLD.total_minor
                            OR NEW.tax_lines_minor <> OLD.tax_lines_minor OR NEW.tax_minor <> OLD.tax_minor OR NEW.tax_added_minor <> OLD.tax_added_minor))
     OR NEW.delivery_minor <> OLD.delivery_minor OR NEW.cod_fee_minor <> OLD.cod_fee_minor
     OR NEW.tracking_token <> OLD.tracking_token OR NEW.created_at <> OLD.created_at OR NEW.confirm_deadline <> OLD.confirm_deadline
     OR NEW.placed_ip <> OLD.placed_ip OR NEW.zone_id IS DISTINCT FROM OLD.zone_id OR NEW.coupon_id IS DISTINCT FROM OLD.coupon_id
     OR NEW.tax_registered <> OLD.tax_registered OR NEW.tax_rate <> OLD.tax_rate OR NEW.tax_inclusive <> OLD.tax_inclusive
     OR NEW.tax_delivery_minor <> OLD.tax_delivery_minor OR NEW.tax_cod_fee_minor <> OLD.tax_cod_fee_minor
     OR NEW.tax_country <> OLD.tax_country OR NEW.tax_number <> OLD.tax_number
     OR NEW.seller_name_ar <> OLD.seller_name_ar OR NEW.seller_name_en <> OLD.seller_name_en OR NEW.seller_address_ar <> OLD.seller_address_ar OR NEW.seller_address_en <> OLD.seller_address_en THEN
    RAISE EXCEPTION 'orders.immutable: what an order was made with does not change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_rule_10_immutable BEFORE UPDATE ON orders FOR EACH ROW
  WHEN (coalesce(current_setting('app.order_erasure', true), '') <> 'on')
  EXECUTE FUNCTION orders_rule_immutable();

-- 20: the refund and the choice to restock only come with a move that carries them.
CREATE FUNCTION orders_rule_lone_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.refund_minor IS DISTINCT FROM OLD.refund_minor OR NEW.refunded_at IS DISTINCT FROM OLD.refunded_at
     OR NEW.restocked <> OLD.restocked OR NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
     OR NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
    RAISE EXCEPTION 'orders.transition_refused: that is part of a move, not a change by itself' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_rule_20_lone_change BEFORE UPDATE ON orders FOR EACH ROW
  WHEN (coalesce(current_setting('app.order_erasure', true), '') <> 'on'
    AND NOT (NEW.status <> OLD.status OR NEW.fulfilment_status <> OLD.fulfilment_status
        OR NEW.payment_status <> OLD.payment_status OR NEW.delivery_attempts <> OLD.delivery_attempts))
  EXECUTE FUNCTION orders_rule_lone_change();

-- 30: a move says who made it.
CREATE FUNCTION orders_rule_actor() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF coalesce(current_setting('app.order_actor_kind', true), '') = '' OR coalesce(current_setting('app.order_actor_id', true), '') = '' THEN
    RAISE EXCEPTION 'orders.actor_missing: a change says who made it' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_rule_30_actor BEFORE UPDATE ON orders FOR EACH ROW
  WHEN (coalesce(current_setting('app.order_erasure', true), '') <> 'on'
    AND (NEW.status <> OLD.status OR NEW.fulfilment_status <> OLD.fulfilment_status
        OR NEW.payment_status <> OLD.payment_status OR NEW.delivery_attempts <> OLD.delivery_attempts))
  EXECUTE FUNCTION orders_rule_actor();

-- 40: a move goes where its row of order_transitions (or the shipments) says, and nowhere else.
CREATE FUNCTION orders_rule_transition() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  m record;
BEGIN
  SELECT * INTO m FROM public.orders_expected_move(OLD);
  IF NEW.status <> m.status OR NEW.fulfilment_status <> m.fulfilment OR NEW.payment_status <> m.payment OR NEW.delivery_attempts <> m.attempts THEN
    RAISE EXCEPTION 'orders.transition_mismatch: % leads to %/%/%, not to %/%/%', coalesce(current_setting('app.order_action', true), ''),
      m.status, m.fulfilment, m.payment, NEW.status, NEW.fulfilment_status, NEW.payment_status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_rule_40_transition BEFORE UPDATE ON orders FOR EACH ROW
  WHEN (coalesce(current_setting('app.order_erasure', true), '') <> 'on'
    AND (NEW.status <> OLD.status OR NEW.fulfilment_status <> OLD.fulfilment_status
        OR NEW.payment_status <> OLD.payment_status OR NEW.delivery_attempts <> OLD.delivery_attempts))
  EXECUTE FUNCTION orders_rule_transition();

-- 50: the money back to the customer is ticked and recorded with its amount, or the move is refused.
CREATE FUNCTION orders_rule_refund() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  m record;
BEGIN
  SELECT * INTO m FROM public.orders_expected_move(OLD);
  IF m.need_refund THEN
    IF OLD.refund_minor IS NOT NULL OR NEW.refund_minor IS DISTINCT FROM OLD.total_minor OR NEW.refunded_at IS NULL THEN
      RAISE EXCEPTION 'orders.refund_required: the merchant ticks that the money went back, with its amount' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.refund_minor IS DISTINCT FROM OLD.refund_minor OR NEW.refunded_at IS DISTINCT FROM OLD.refunded_at THEN
    RAISE EXCEPTION 'orders.refund_unexpected: this move does not refund' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_rule_50_refund BEFORE UPDATE ON orders FOR EACH ROW
  WHEN (coalesce(current_setting('app.order_erasure', true), '') <> 'on'
    AND (NEW.status <> OLD.status OR NEW.fulfilment_status <> OLD.fulfilment_status
        OR NEW.payment_status <> OLD.payment_status OR NEW.delivery_attempts <> OLD.delivery_attempts))
  EXECUTE FUNCTION orders_rule_refund();

-- 60: only some moves choose to restock.
CREATE FUNCTION orders_rule_restock() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT (SELECT stock_choice FROM public.orders_expected_move(OLD)) THEN
    RAISE EXCEPTION 'orders.restock_unexpected: only a return after delivery chooses to restock' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_rule_60_restock BEFORE UPDATE ON orders FOR EACH ROW
  WHEN (coalesce(current_setting('app.order_erasure', true), '') <> 'on'
    AND (NEW.status <> OLD.status OR NEW.fulfilment_status <> OLD.fulfilment_status
        OR NEW.payment_status <> OLD.payment_status OR NEW.delivery_attempts <> OLD.delivery_attempts)
    AND NEW.restocked <> OLD.restocked)
  EXECUTE FUNCTION orders_rule_restock();

-- The database, not the caller, writes the version and the times. Its trigger keeps the name orders_guard_update:
-- 0055 and customers_backfill() (0080) switch that name off to write what no person changed, and this is what they
-- meant to stop. It sorts before the numbered rules, which read neither the version nor the times of a move.
CREATE FUNCTION orders_rule_stamp() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  at timestamptz := public.orders_now();
BEGIN
  NEW.version := OLD.version + 1;
  NEW.updated_at := at;
  IF NEW.status <> OLD.status OR NEW.fulfilment_status <> OLD.fulfilment_status
     OR NEW.payment_status <> OLD.payment_status OR NEW.delivery_attempts <> OLD.delivery_attempts THEN
    IF NEW.status = 'confirmed' AND OLD.confirmed_at IS NULL THEN NEW.confirmed_at := at; ELSE NEW.confirmed_at := OLD.confirmed_at; END IF;
    IF NEW.status = 'completed' AND OLD.status <> 'completed' THEN NEW.completed_at := at; ELSE NEW.completed_at := OLD.completed_at; END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_guard_update BEFORE UPDATE ON orders FOR EACH ROW
  WHEN (coalesce(current_setting('app.order_erasure', true), '') <> 'on')
  EXECUTE FUNCTION orders_rule_stamp();

-- 80: every status that changed is a row of history.
CREATE FUNCTION orders_rule_history() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  who_kind text := coalesce(current_setting('app.order_actor_kind', true), '');
  who_id text := coalesce(current_setting('app.order_actor_id', true), '');
  why text := coalesce(current_setting('app.order_reason', true), '');
  at timestamptz := public.orders_now();
  label text := coalesce(NULLIF(current_setting('app.order_label', true), ''), current_setting('app.order_action', true), '');
BEGIN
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
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_rule_80_history BEFORE UPDATE ON orders FOR EACH ROW
  WHEN (coalesce(current_setting('app.order_erasure', true), '') <> 'on'
    AND (NEW.status <> OLD.status OR NEW.fulfilment_status <> OLD.fulfilment_status
        OR NEW.payment_status <> OLD.payment_status OR NEW.delivery_attempts <> OLD.delivery_attempts))
  EXECUTE FUNCTION orders_rule_history();

-- 90: a returned order counts against its phone.
CREATE FUNCTION orders_rule_phone_returns() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  at timestamptz := public.orders_now();
BEGIN
  INSERT INTO public.order_phone_returns (store_id, phone, returns, updated_at) VALUES (NEW.store_id, NEW.phone, 1, at)
    ON CONFLICT (store_id, phone) DO UPDATE SET returns = public.order_phone_returns.returns + 1, updated_at = at;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_rule_90_phone_returns BEFORE UPDATE ON orders FOR EACH ROW
  WHEN (coalesce(current_setting('app.order_erasure', true), '') <> 'on'
    AND NEW.status = 'returned' AND OLD.status <> 'returned')
  EXECUTE FUNCTION orders_rule_phone_returns();
