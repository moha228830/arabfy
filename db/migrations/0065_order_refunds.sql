-- PAY-4 (spec 18.3): a partial refund by lines. order_refunds is the refund as a whole (what, why, who), its lines say how
-- many of each order line go back, and the ledger refund row it pays out carries its id (payment_transactions.refund_id).
-- Added to, never changed, like the ledger. Every rule below is the database's, under the order's row lock, so two
-- refunds at once cannot both pass:
--   * only while the payment is collected;
--   * a line's refunded quantity, over all refunds, never exceeds the quantity ordered;
--   * a line's amount is its unit price times the quantity: no free amounts;
--   * the shipping refunded, over all refunds, never exceeds the order's delivery fee;
--   * at COMMIT: the refund's amount is its lines plus its shipping, it has a line, and the ledger rows that carry its id add up to it.
-- That a partial refund never brings the refundable amount to zero is the ledger insert's rule (0064).
-- Runs as arabfy_migrator.

CREATE TABLE order_refunds (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  amount_minor bigint NOT NULL,
  shipping_minor bigint NOT NULL DEFAULT 0,
  reason text NOT NULL DEFAULT '',
  actor_kind text NOT NULL,
  actor_id text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT order_refunds_order_key UNIQUE (store_id, id, order_id),
  CONSTRAINT order_refunds_order_fkey FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT order_refunds_amount_check CHECK (amount_minor > 0 AND shipping_minor >= 0 AND shipping_minor <= amount_minor),
  CONSTRAINT order_refunds_reason_check CHECK (char_length(reason) <= 500)
);
CREATE INDEX order_refunds_order_idx ON order_refunds (store_id, order_id, at);

CREATE TABLE order_refund_lines (
  store_id uuid NOT NULL REFERENCES stores (id),
  refund_id uuid NOT NULL,
  line_id uuid NOT NULL,
  quantity integer NOT NULL,
  amount_minor bigint NOT NULL,
  restock boolean NOT NULL DEFAULT false,
  PRIMARY KEY (store_id, refund_id, line_id),
  CONSTRAINT order_refund_lines_refund_fkey FOREIGN KEY (store_id, refund_id) REFERENCES order_refunds (store_id, id),
  CONSTRAINT order_refund_lines_line_fkey FOREIGN KEY (store_id, line_id) REFERENCES order_lines (store_id, id),
  CONSTRAINT order_refund_lines_quantity_check CHECK (quantity >= 1),
  CONSTRAINT order_refund_lines_amount_check CHECK (amount_minor >= 0)
);
CREATE INDEX order_refund_lines_line_idx ON order_refund_lines (store_id, line_id);

ALTER TABLE payment_transactions
  ADD CONSTRAINT payment_transactions_refund_fkey FOREIGN KEY (store_id, refund_id, order_id) REFERENCES order_refunds (store_id, id, order_id);

ALTER TABLE order_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_refunds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_refunds
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE order_refund_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_refund_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_refund_lines
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE UPDATE, DELETE, TRUNCATE ON order_refunds, order_refund_lines FROM arabfy_app;

CREATE FUNCTION order_refunds_immutable() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'payments.ledger_immutable: a refund is added, never changed or removed' USING ERRCODE = 'check_violation';
END
$$;
CREATE TRIGGER order_refunds_no_update BEFORE UPDATE OR DELETE ON order_refunds FOR EACH ROW EXECUTE FUNCTION order_refunds_immutable();
CREATE TRIGGER order_refunds_no_truncate BEFORE TRUNCATE ON order_refunds FOR EACH STATEMENT EXECUTE FUNCTION order_refunds_immutable();
CREATE TRIGGER order_refund_lines_no_update BEFORE UPDATE OR DELETE ON order_refund_lines FOR EACH ROW EXECUTE FUNCTION order_refunds_immutable();
CREATE TRIGGER order_refund_lines_no_truncate BEFORE TRUNCATE ON order_refund_lines FOR EACH STATEMENT EXECUTE FUNCTION order_refunds_immutable();

CREATE FUNCTION order_refunds_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  o record;
  earlier bigint;
BEGIN
  SELECT x.payment_status, x.delivery_minor INTO o FROM public.orders x WHERE x.store_id = NEW.store_id AND x.id = NEW.order_id FOR UPDATE;
  IF NOT FOUND OR o.payment_status <> 'collected' THEN
    RAISE EXCEPTION 'payments.refund_not_collected: a partial refund is only for an order whose payment is collected' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(r.shipping_minor), 0)::bigint INTO earlier FROM public.order_refunds r WHERE r.store_id = NEW.store_id AND r.order_id = NEW.order_id;
  IF earlier + NEW.shipping_minor > o.delivery_minor THEN
    RAISE EXCEPTION 'payments.refund_shipping_exceeds: the shipping refunded is at most the delivery fee' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER order_refunds_guard BEFORE INSERT ON order_refunds FOR EACH ROW EXECUTE FUNCTION order_refunds_guard();

CREATE FUNCTION order_refund_lines_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  r record;
  l record;
  earlier bigint;
BEGIN
  SELECT x.order_id INTO r FROM public.order_refunds x WHERE x.store_id = NEW.store_id AND x.id = NEW.refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payments.refund_line_exceeds: the refund of this line is not in this store' USING ERRCODE = 'check_violation';
  END IF;
  -- The order row first: every refund of this order takes turns here.
  PERFORM 1 FROM public.orders x WHERE x.store_id = NEW.store_id AND x.id = r.order_id FOR UPDATE;
  SELECT y.order_id, y.quantity, y.unit_price_minor INTO l FROM public.order_lines y WHERE y.store_id = NEW.store_id AND y.id = NEW.line_id;
  IF NOT FOUND OR l.order_id <> r.order_id THEN
    RAISE EXCEPTION 'payments.refund_line_exceeds: a line refunded belongs to the order refunded' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(z.quantity), 0)::bigint INTO earlier FROM public.order_refund_lines z WHERE z.store_id = NEW.store_id AND z.line_id = NEW.line_id;
  IF earlier + NEW.quantity > l.quantity THEN
    RAISE EXCEPTION 'payments.refund_line_exceeds: more of a line refunded than was ordered' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.amount_minor <> l.unit_price_minor * NEW.quantity THEN
    RAISE EXCEPTION 'payments.refund_line_amount: a line is refunded at its unit price times the quantity' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER order_refund_lines_guard BEFORE INSERT ON order_refund_lines FOR EACH ROW EXECUTE FUNCTION order_refund_lines_guard();

-- At COMMIT: the refund adds up. Its amount is its lines plus its shipping, it has at least one line, and the ledger rows
-- that carry its id are exactly that amount.
CREATE FUNCTION order_refund_deferred() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  the_refund uuid;
  r record;
  lines_total bigint;
  lines_count bigint;
  paid bigint;
BEGIN
  IF TG_TABLE_NAME = 'order_refunds' THEN the_refund := NEW.id; ELSE the_refund := NEW.refund_id; END IF;
  SELECT x.amount_minor, x.shipping_minor INTO r FROM public.order_refunds x WHERE x.store_id = NEW.store_id AND x.id = the_refund;
  SELECT coalesce(sum(z.amount_minor), 0)::bigint, count(*) INTO lines_total, lines_count
    FROM public.order_refund_lines z WHERE z.store_id = NEW.store_id AND z.refund_id = the_refund;
  SELECT coalesce(sum(t.amount_minor), 0)::bigint INTO paid
    FROM public.payment_transactions t WHERE t.store_id = NEW.store_id AND t.refund_id = the_refund AND t.kind = 'refund';
  IF lines_count = 0 OR r.amount_minor <> lines_total + r.shipping_minor OR paid <> r.amount_minor THEN
    RAISE EXCEPTION 'payments.refund_mismatch: a refund is its lines plus its shipping, and the ledger pays exactly that' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER order_refunds_check AFTER INSERT ON order_refunds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION order_refund_deferred();
CREATE CONSTRAINT TRIGGER order_refund_lines_check AFTER INSERT ON order_refund_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION order_refund_deferred();
