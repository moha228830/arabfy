-- Spec 18.7 (m21, SHP-5): every order that exists gets the one shipment it has always had, in the state it was in: the same delivery
-- status, the same attempts, the same courier. The order itself is not touched, so no order changes its state. An order that ended
-- before it was delivered (rejected, expired, cancelled) gets a cancelled shipment. It can run again: an order that has a shipment
-- is left alone (`shipments_backfill()` returns how many orders it gave one to).

CREATE FUNCTION shipments_backfill() RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  made record;
  given integer := 0;
  n integer;
BEGIN
  FOR made IN SELECT s.id FROM public.stores s LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    INSERT INTO public.shipments (store_id, id, order_id, number, status, attempts, cash_collected, courier_name, courier_tracking, created_at, updated_at)
    SELECT o.store_id, gen_random_uuid(), o.id, 1,
           CASE WHEN o.status IN ('rejected', 'expired', 'cancelled') THEN 'cancelled' ELSE o.fulfilment_status END,
           CASE WHEN o.status IN ('rejected', 'expired', 'cancelled') THEN 0 ELSE o.delivery_attempts END,
           o.payment_method = 'cod' AND o.fulfilment_status = 'delivered' AND (o.payment_status = 'collected' OR o.status = 'returned'),
           o.courier_name, o.courier_tracking, o.created_at, o.updated_at
      FROM public.orders o
     WHERE o.store_id = made.id AND NOT EXISTS (SELECT 1 FROM public.shipments s WHERE s.store_id = o.store_id AND s.order_id = o.id);
    GET DIAGNOSTICS n = ROW_COUNT;
    given := given + n;
    INSERT INTO public.shipment_lines (store_id, shipment_id, order_line_id, quantity)
    SELECT l.store_id, s.id, l.id, l.quantity
      FROM public.order_lines l JOIN public.shipments s ON s.store_id = l.store_id AND s.order_id = l.order_id AND s.number = 1
     WHERE l.store_id = made.id AND NOT EXISTS (SELECT 1 FROM public.shipment_lines sl WHERE sl.store_id = l.store_id AND sl.order_line_id = l.id);
  END LOOP;
  RETURN given;
END
$$;
REVOKE ALL ON FUNCTION shipments_backfill() FROM PUBLIC;

SELECT shipments_backfill();
