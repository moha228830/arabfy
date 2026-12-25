-- Spec 18.4 (m20): money given back through a gateway. Runs as arabfy_migrator. Backward-compatible by construction
-- (spec section 6): one new table, one new function and one new trigger on payment_transactions that only adds a row.
--
-- A refund of an order paid by card is a row of the ledger (m19), written in the order's own transaction. The gateway has
-- not been asked yet: asking happens outside any transaction. The trigger below writes, in the SAME transaction as the
-- ledger row, one row here saying "this refund is still to be sent"; a worker sends it and moves the row.
--
--   status   pending -> done | refused. `refused` is the gateway saying no (or the payment not being found); the merchant is
--            told through the activity log and gives the money back by hand. A pending row is retried with a wait;
--            it is claimed by moving next_attempt_at forward.
--   attempts how many times a worker took it
CREATE TABLE payment_refund_forwards (
  store_id uuid NOT NULL REFERENCES stores (id),
  ledger_id uuid NOT NULL,
  order_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  provider_ref text,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL,
  settled_at timestamptz,
  PRIMARY KEY (store_id, ledger_id),
  -- No foreign key to the ledger: it would make TRUNCATE of the ledger fail on the key before the immutability guard speaks. The trigger below is the only writer.
  CONSTRAINT payment_refund_forwards_status_check CHECK (status IN ('pending', 'done', 'refused')),
  CONSTRAINT payment_refund_forwards_settled_check CHECK ((status = 'pending') = (settled_at IS NULL)),
  CONSTRAINT payment_refund_forwards_reason_check CHECK (char_length(reason) <= 200)
);

CREATE INDEX payment_refund_forwards_due_idx ON payment_refund_forwards (next_attempt_at) WHERE status = 'pending';
CREATE INDEX payment_refund_forwards_order_idx ON payment_refund_forwards (store_id, order_id);

ALTER TABLE payment_refund_forwards ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_refund_forwards FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment_refund_forwards
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON payment_refund_forwards FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON payment_refund_forwards TO arabfy_app;
GRANT SELECT (store_id, ledger_id, status, next_attempt_at) ON payment_refund_forwards TO arabfy_platform;
CREATE POLICY platform_read ON payment_refund_forwards FOR SELECT TO arabfy_platform USING (status = 'pending');

CREATE FUNCTION payment_refund_forward_queue() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.kind = 'refund' AND NEW.provider = 'card' THEN
    INSERT INTO public.payment_refund_forwards (store_id, ledger_id, order_id, next_attempt_at, created_at)
    VALUES (NEW.store_id, NEW.id, NEW.order_id, NEW.at, NEW.at);
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER payment_refund_forward_queue AFTER INSERT ON payment_transactions FOR EACH ROW EXECUTE FUNCTION payment_refund_forward_queue();
