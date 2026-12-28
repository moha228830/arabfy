-- Spec 18.15 (m27 B; UPS-4, UPS-5): accepting the offer on a cash-on-delivery order adds a line to the same order.
-- The orders guard freezes an order's money. This is the newest orders_guard_update (0140), whole, with ONE more branch:
-- under app.order_action = 'offer_add', for a cash-on-delivery order that nothing has been collected for, that has not
-- started to move and is still waiting or confirmed, the subtotal, discount, total and tax of the lines may GROW with the
-- line that was inserted in the same transaction. Everything else is refused as before.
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
  -- m27 B: the one change of money an order may take after it is made (spec 18.15): a line added by its offer.
  offer_add boolean;
BEGIN
  offer_add := act = 'offer_add'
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

-- An UPDATE that moves the subtotal (only the branch above can) is held to the same two rules an insert is: the lines
-- add up to the subtotal, and their taxes and discount shares to the order's.
CREATE CONSTRAINT TRIGGER orders_m27b_lines_check AFTER UPDATE OF subtotal_minor ON orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orders_check_lines();
CREATE CONSTRAINT TRIGGER orders_m27b_tax_lines_check AFTER UPDATE OF subtotal_minor ON orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orders_tax_lines_check();
