-- PAY-3 (spec 18.3): the orders that were paid before the ledger existed get the rows their status says,
-- so the deferred check that comes next (0064) holds for every order that is already there.
-- A collected or refunded order gets one capture of its total, at the time of the history row that collected it;
-- a refunded order also gets the refund of what it recorded, at its refund time. Actor `system`, key `backfill:<order>:<kind>`.
-- A zero total has no money to record (a ledger row is always positive), and its status needs none.
-- Data only, and it can run again: a row with the key is kept, so a second run writes nothing.
DO $$
DECLARE
  made record;
BEGIN
  FOR made IN SELECT s.id FROM public.stores s LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    INSERT INTO public.payment_transactions
      (store_id, id, order_id, kind, amount_minor, currency, provider, provider_ref, idempotency_key, refund_id, actor_kind, actor_id, at)
    SELECT o.store_id, gen_random_uuid(), o.id, 'capture', o.total_minor, o.currency, o.payment_method, NULL,
           'backfill:' || o.id::text || ':capture', NULL, 'system', 'backfill',
           coalesce((SELECT max(h.at) FROM public.order_status_history h
                      WHERE h.store_id = o.store_id AND h.order_id = o.id AND h.machine = 'payment' AND h.to_status = 'collected'), o.updated_at)
      FROM public.orders o
     WHERE o.store_id = made.id AND o.payment_status IN ('collected', 'refunded') AND o.total_minor > 0
    ON CONFLICT (store_id, provider, idempotency_key) DO NOTHING;

    INSERT INTO public.payment_transactions
      (store_id, id, order_id, kind, amount_minor, currency, provider, provider_ref, idempotency_key, refund_id, actor_kind, actor_id, at)
    SELECT o.store_id, gen_random_uuid(), o.id, 'refund', o.refund_minor, o.currency, o.payment_method, NULL,
           'backfill:' || o.id::text || ':refund', NULL, 'system', 'backfill',
           coalesce(o.refunded_at,
                    (SELECT max(h.at) FROM public.order_status_history h
                      WHERE h.store_id = o.store_id AND h.order_id = o.id AND h.machine = 'payment' AND h.to_status = 'refunded'), o.updated_at)
      FROM public.orders o
     WHERE o.store_id = made.id AND o.payment_status = 'refunded' AND o.refund_minor > 0
    ON CONFLICT (store_id, provider, idempotency_key) DO NOTHING;
  END LOOP;
END $$;
