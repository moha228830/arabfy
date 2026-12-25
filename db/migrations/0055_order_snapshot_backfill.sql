-- ORD-27: the orders placed before the snapshot get what can still be known: the names and the
-- fee of the zone as it is now (an order's delivery charge is the fee itself unless the free
-- threshold made it free), and the method's name. Data only, and it can run again: a row that
-- already has a name is left alone.
--
-- The update guard of orders (a version bump and a new `updated_at` on every ordinary write) is
-- off while it runs: this is no change a person made, and `updated_at` tells a late order.
ALTER TABLE orders DISABLE TRIGGER orders_guard_update;

-- Row level security applies to the owner too, so each store is entered in turn.
DO $$
DECLARE
  made record;
BEGIN
  FOR made IN SELECT s.id FROM public.stores s LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    UPDATE public.orders o
       SET zone_name_ar = z.name_ar, zone_name_en = z.name_en,
           zone_fee_minor = CASE WHEN o.delivery_minor > 0 THEN o.delivery_minor ELSE z.fee_amount END
      FROM public.delivery_zones z
     WHERE z.store_id = o.store_id AND z.id = o.zone_id AND o.zone_name_ar = '' AND o.zone_name_en = '' AND o.zone_fee_minor IS NULL;
    UPDATE public.orders o
       SET payment_method_name_ar = CASE o.payment_method WHEN 'cod' THEN 'الدفع عند الاستلام' ELSE 'دفع يدوي (تحويل)' END,
           payment_method_name_en = CASE o.payment_method WHEN 'cod' THEN 'Cash on delivery' ELSE 'Manual payment (transfer)' END
     WHERE o.payment_method_name_ar = '' AND o.payment_method_name_en = '';
  END LOOP;
END $$;

ALTER TABLE orders ENABLE TRIGGER orders_guard_update;
