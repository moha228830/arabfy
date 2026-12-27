-- Spec 18.8 (m24 part A, INV-5, INV-6): a partial refund of an order of a store registered for tax gives back what the customer paid.
-- Runs as arabfy_migrator. Redefines two guards of 0065 from their only definition, and changes nothing for an order without tax:
--
--   order_refunds_guard       the shipping refunded is at most the delivery fee, plus its tax when prices were exclusive
--   order_refund_lines_guard  (newest definition: 0106) a line is refunded at its unit price times the quantity, a return at its net value; for a taxed
--                             order, either way, at its net paid amount share:
--                             (line total - its share of the discount + its tax when exclusive) * units / ordered, half up on the units
--                             refunded so far, so all the refunds of a line add up to exactly what was paid for it

CREATE OR REPLACE FUNCTION order_refunds_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  o record;
  earlier bigint;
  cap bigint;
BEGIN
  SELECT x.payment_status, x.delivery_minor, x.tax_registered, x.tax_inclusive, x.tax_delivery_minor INTO o
    FROM public.orders x WHERE x.store_id = NEW.store_id AND x.id = NEW.order_id FOR UPDATE;
  IF NOT FOUND OR o.payment_status <> 'collected' THEN
    RAISE EXCEPTION 'payments.refund_not_collected: a partial refund is only for an order whose payment is collected' USING ERRCODE = 'check_violation';
  END IF;
  cap := o.delivery_minor + CASE WHEN o.tax_registered AND NOT o.tax_inclusive THEN o.tax_delivery_minor ELSE 0 END;
  SELECT coalesce(sum(r.shipping_minor), 0)::bigint INTO earlier FROM public.order_refunds r WHERE r.store_id = NEW.store_id AND r.order_id = NEW.order_id;
  IF earlier + NEW.shipping_minor > cap THEN
    RAISE EXCEPTION 'payments.refund_shipping_exceeds: the shipping refunded is at most the delivery fee' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION order_refund_lines_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  r record;
  l record;
  o record;
  earlier bigint;
  net numeric;
  expected bigint;
BEGIN
  SELECT x.order_id, x.return_id INTO r FROM public.order_refunds x WHERE x.store_id = NEW.store_id AND x.id = NEW.refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payments.refund_line_exceeds: the refund of this line is not in this store' USING ERRCODE = 'check_violation';
  END IF;
  SELECT x.tax_registered, x.tax_inclusive INTO o FROM public.orders x WHERE x.store_id = NEW.store_id AND x.id = r.order_id FOR UPDATE;
  SELECT y.order_id, y.quantity, y.unit_price_minor, y.line_total_minor, y.discount_share_minor, y.tax_minor INTO l
    FROM public.order_lines y WHERE y.store_id = NEW.store_id AND y.id = NEW.line_id;
  IF NOT FOUND OR l.order_id <> r.order_id THEN
    RAISE EXCEPTION 'payments.refund_line_exceeds: a line refunded belongs to the order refunded' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(z.quantity), 0)::bigint INTO earlier FROM public.order_refund_lines z WHERE z.store_id = NEW.store_id AND z.line_id = NEW.line_id;
  IF earlier + NEW.quantity > l.quantity THEN
    RAISE EXCEPTION 'payments.refund_line_exceeds: more of a line refunded than was ordered' USING ERRCODE = 'check_violation';
  END IF;
  IF o.tax_registered THEN
    -- a taxed order, partial refund or return: the net paid share, whatever the refund is for
    net := l.line_total_minor - l.discount_share_minor + CASE WHEN o.tax_inclusive THEN 0 ELSE l.tax_minor END;
    expected := div(2 * net * (earlier + NEW.quantity) + l.quantity, 2 * l.quantity) - div(2 * net * earlier + l.quantity, 2 * l.quantity);
  ELSIF r.return_id IS NULL THEN
    expected := l.unit_price_minor * NEW.quantity;
  ELSE
    expected := public.order_line_net_amount(NEW.store_id, NEW.line_id, earlier::integer, NEW.quantity);
  END IF;
  IF NEW.amount_minor <> expected THEN
    RAISE EXCEPTION 'payments.refund_line_amount: a line is refunded at its unit price times the quantity (a return at its net value; a taxed order at its net paid share)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
