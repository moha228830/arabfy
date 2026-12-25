-- contract: orders_method_check is redrawn to take the card method (spec 18.3); every running version writes only cod or manual, which the new check still takes
--
-- Spec 18.3 (m19): the card method joins the order machines, and every movement of money gets a
-- ledger row that is added and never changed.
--
-- 1. card: collected any time after confirmation, like manual. It is not offered to a shopper
--    until a gateway is installed (m20); the machines below simply take it wherever manual goes.
-- 2. payment_transactions: capture, refund, correction. Rows are added in the transaction of the
--    movement they record; nobody updates or deletes one, the application role included. The
--    deferred check that ties an order's payment status to its rows comes in a later file.

ALTER TABLE orders DROP CONSTRAINT orders_method_check;
ALTER TABLE orders ADD CONSTRAINT orders_method_check CHECK (payment_method IN ('cod', 'manual', 'card'));

-- Every row that takes both methods takes card too; the method-specific rows of manual get a card twin.
UPDATE order_transitions SET methods = methods || '{card}'::text[] WHERE methods @> '{cod,manual}'::text[] AND NOT methods @> '{card}'::text[];
INSERT INTO order_transitions
  (action, variant, from_status, from_fulfilment, from_payment, methods, attempts_below, not_late,
   to_status, to_fulfilment, to_payment, attempts_delta, refund, stock, coupon)
SELECT action, 'card', from_status, from_fulfilment, from_payment, '{card}', attempts_below, not_late,
       to_status, to_fulfilment, to_payment, attempts_delta, refund, stock, coupon
  FROM order_transitions
 WHERE variant = 'manual' AND action IN ('collect', 'fix_undeliver')
ON CONFLICT (action, variant) DO NOTHING;

CREATE TABLE payment_transactions (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  kind text NOT NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL,
  provider text NOT NULL,
  provider_ref text,
  idempotency_key text NOT NULL,
  -- The partial refund this row pays out (order_refunds, a later file); null for every other row.
  refund_id uuid,
  actor_kind text NOT NULL,
  actor_id text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT payment_transactions_order_fkey FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT payment_transactions_idempotency_key UNIQUE (store_id, provider, idempotency_key),
  CONSTRAINT payment_transactions_kind_check CHECK (kind IN ('capture', 'refund', 'correction')),
  CONSTRAINT payment_transactions_amount_check CHECK (amount_minor > 0),
  CONSTRAINT payment_transactions_provider_check CHECK (provider IN ('cod', 'manual', 'card')),
  CONSTRAINT payment_transactions_refund_check CHECK (refund_id IS NULL OR kind = 'refund'),
  CONSTRAINT payment_transactions_key_check CHECK (char_length(idempotency_key) BETWEEN 1 AND 200),
  CONSTRAINT payment_transactions_ref_check CHECK (provider_ref IS NULL OR char_length(provider_ref) <= 200)
);

CREATE INDEX payment_transactions_order_idx ON payment_transactions (store_id, order_id, at);

ALTER TABLE payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_transactions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment_transactions
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE UPDATE, DELETE, TRUNCATE ON payment_transactions FROM arabfy_app;

-- A ledger row is never changed, by any role: the refusal is in the table itself, not only in grants.
CREATE FUNCTION payment_transactions_immutable() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'payments.ledger_immutable: a ledger row is added, never changed or removed' USING ERRCODE = 'check_violation';
END
$$;

CREATE TRIGGER payment_transactions_no_update BEFORE UPDATE OR DELETE ON payment_transactions
  FOR EACH ROW EXECUTE FUNCTION payment_transactions_immutable();
CREATE TRIGGER payment_transactions_no_truncate BEFORE TRUNCATE ON payment_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION payment_transactions_immutable();
