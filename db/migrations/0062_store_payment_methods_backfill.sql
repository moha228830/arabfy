-- Spec 18.3 (PAY-1): the stores that exist get their rows, from what they have today. Data only, and it can run again:
-- a row that is there stays as it is, so a change the merchant made since is never overwritten.
--   cod: on (it was always offered); the fee is the one the store was charging, which is the older amount while its
--        switch was on and nothing while it was off. The older columns are left as they are.
--   manual: on (it is still shown only once the store has written its instructions).
--   card: off (no gateway can be installed before m20).
DO $$
DECLARE
  made record;
BEGIN
  FOR made IN SELECT s.id FROM public.stores s LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    INSERT INTO public.store_payment_methods (store_id, method, enabled, fee_minor)
    SELECT made.id, 'cod', true,
           coalesce((SELECT CASE WHEN c.cod_fee_enabled THEN c.cod_fee_amount ELSE 0 END FROM public.checkout_settings c WHERE c.store_id = made.id), 0)
    ON CONFLICT (store_id, method) DO NOTHING;
    INSERT INTO public.store_payment_methods (store_id, method, enabled) VALUES (made.id, 'manual', true), (made.id, 'card', false)
    ON CONFLICT (store_id, method) DO NOTHING;
  END LOOP;
END $$;
