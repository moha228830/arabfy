-- ORD-25: the coupon use goes back when an order comes back, before delivery (`back`) or
-- after it (`return_after`). Data only: the table of moves gains the flag on those rows
-- (a copy of domain/machines.ts), and the uses that stayed held on orders that already
-- came back are freed. Both statements can run again and change nothing.
UPDATE order_transitions SET coupon = true WHERE action IN ('back', 'return_after');

-- Row level security applies to the owner too, so each store is entered in turn.
DO $$
DECLARE
  made record;
BEGIN
  FOR made IN SELECT s.id FROM public.stores s LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    UPDATE public.coupon_redemptions r
       SET released_at = o.updated_at
      FROM public.orders o
     WHERE o.store_id = r.store_id AND o.id = r.order_id AND o.status = 'returned' AND r.released_at IS NULL;
  END LOOP;
END $$;
