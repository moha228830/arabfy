-- ORD-28: the orders that came back before the table existed get their row, from what the order kept:
-- a package back with the merchant is an `undelivered` return (its stock always went back), any other is
-- `after_delivery` (its stock went back if the merchant chose so). The reason is the one the history wrote.
-- Data only, and it can run again: an order that has a row keeps it.
DO $$
DECLARE
  made record;
BEGIN
  FOR made IN SELECT s.id FROM public.stores s LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    INSERT INTO public.order_returns (store_id, id, order_id, kind, restocked, refund_minor, reason, created_at)
    SELECT o.store_id, gen_random_uuid(), o.id,
           CASE WHEN o.fulfilment_status = 'returned_to_merchant' THEN 'undelivered' ELSE 'after_delivery' END,
           o.fulfilment_status = 'returned_to_merchant' OR o.restocked,
           coalesce(o.refund_minor, 0),
           coalesce((SELECT h.reason FROM public.order_status_history h
                      WHERE h.store_id = o.store_id AND h.order_id = o.id AND h.machine = 'order' AND h.to_status = 'returned'
                      ORDER BY h.at DESC LIMIT 1), ''),
           o.updated_at
      FROM public.orders o
     WHERE o.store_id = made.id AND o.status = 'returned'
    ON CONFLICT (store_id, order_id) DO NOTHING;
  END LOOP;
END $$;
