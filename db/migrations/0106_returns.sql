-- Spec 18.7 (m21, RTN-1..RTN-4): returns. The merchant asks for delivered lines and quantities, approves or refuses, records what came back
-- (each line restocked or written off), and the money goes back through the partial refund of 0065, linked to the return.
-- Runs as arabfy_migrator. Adds tables and one column, and redefines two guards so that a refund that belongs to a return may
--   * be worth the NET price of the line (the order's discount shared by the value of the lines, the last line taking the rest), and
--   * be the last of the money (a full return is a refund of everything the lines and the shipping were paid).
-- A refund without a return keeps every rule it had.

CREATE TABLE returns (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  number smallint NOT NULL,
  status text NOT NULL DEFAULT 'requested',
  reason text NOT NULL DEFAULT '',
  decision_note text NOT NULL DEFAULT '',
  refund_shipping_minor bigint NOT NULL DEFAULT 0,
  refund_id uuid,
  refunded_minor bigint NOT NULL DEFAULT 0,
  requested_by_kind text NOT NULL,
  requested_by_id text NOT NULL,
  requested_at timestamptz NOT NULL,
  decided_at timestamptz,
  received_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT returns_number_key UNIQUE (store_id, order_id, number),
  CONSTRAINT returns_status_check CHECK (status IN ('requested', 'approved', 'refused', 'received')),
  CONSTRAINT returns_text_check CHECK (char_length(reason) <= 500 AND char_length(decision_note) <= 500),
  CONSTRAINT returns_money_check CHECK (refund_shipping_minor >= 0 AND refunded_minor >= 0),
  CONSTRAINT returns_decided_check CHECK ((status = 'requested') = (decided_at IS NULL)),
  CONSTRAINT returns_received_check CHECK ((status = 'received') = (received_at IS NOT NULL))
);
CREATE INDEX returns_order_idx ON returns (store_id, order_id, number);

CREATE TABLE return_lines (
  store_id uuid NOT NULL REFERENCES stores (id),
  return_id uuid NOT NULL,
  order_line_id uuid NOT NULL,
  quantity integer NOT NULL,
  received_quantity integer,
  disposition text,
  refund_minor bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, return_id, order_line_id),
  FOREIGN KEY (store_id, return_id) REFERENCES returns (store_id, id),
  FOREIGN KEY (store_id, order_line_id) REFERENCES order_lines (store_id, id),
  CONSTRAINT return_lines_quantity_check CHECK (quantity BETWEEN 1 AND 1000 AND (received_quantity IS NULL OR received_quantity BETWEEN 0 AND quantity)),
  CONSTRAINT return_lines_disposition_check CHECK (disposition IS NULL OR disposition IN ('restock', 'write_off')),
  CONSTRAINT return_lines_received_check CHECK ((received_quantity IS NULL) = (disposition IS NULL)),
  CONSTRAINT return_lines_money_check CHECK (refund_minor >= 0)
);
CREATE INDEX return_lines_line_idx ON return_lines (store_id, order_line_id);

ALTER TABLE order_refunds ADD COLUMN return_id uuid;

ALTER TABLE returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE returns FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON returns USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE return_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE return_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON return_lines USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE DELETE ON returns, return_lines FROM arabfy_app;

-- What a quantity of a line is worth to the shopper: the line's value less its share of the order's discount, by value, the last line
-- taking what is left, then that line's quantity by quantity (the quantities that came before are subtracted, so the parts add up).
-- The same as `returnLineAmount` in src/modules/orders/domain/returns.ts.
CREATE FUNCTION order_line_net_amount(p_store uuid, p_line uuid, p_earlier integer, p_quantity integer) RETURNS bigint
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  o record;
  l record;
  lines_total bigint;
  others bigint;
  share bigint;
  net bigint;
BEGIN
  SELECT x.order_id, x.quantity, x.line_total_minor, x.position INTO l FROM public.order_lines x WHERE x.store_id = p_store AND x.id = p_line;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT y.discount_minor INTO o FROM public.orders y WHERE y.store_id = p_store AND y.id = l.order_id;
  SELECT coalesce(sum(z.line_total_minor), 0)::bigint INTO lines_total FROM public.order_lines z WHERE z.store_id = p_store AND z.order_id = l.order_id;
  IF o.discount_minor = 0 OR lines_total = 0 THEN
    share := 0;
  ELSIF NOT EXISTS (SELECT 1 FROM public.order_lines z WHERE z.store_id = p_store AND z.order_id = l.order_id AND z.position > l.position) THEN
    SELECT coalesce(sum((o.discount_minor * z.line_total_minor) / lines_total), 0)::bigint INTO others
      FROM public.order_lines z WHERE z.store_id = p_store AND z.order_id = l.order_id AND z.position < l.position;
    share := o.discount_minor - others;
  ELSE
    share := (o.discount_minor * l.line_total_minor) / lines_total;
  END IF;
  net := l.line_total_minor - share;
  RETURN (net * (p_earlier + p_quantity)) / l.quantity - (net * p_earlier) / l.quantity;
END
$$;
GRANT EXECUTE ON FUNCTION order_line_net_amount(uuid, uuid, integer, integer) TO arabfy_app, arabfy_platform;

CREATE OR REPLACE FUNCTION order_refund_lines_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  r record;
  l record;
  earlier bigint;
  expected bigint;
BEGIN
  SELECT x.order_id, x.return_id INTO r FROM public.order_refunds x WHERE x.store_id = NEW.store_id AND x.id = NEW.refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payments.refund_line_exceeds: the refund of this line is not in this store' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM public.orders x WHERE x.store_id = NEW.store_id AND x.id = r.order_id FOR UPDATE;
  SELECT y.order_id, y.quantity, y.unit_price_minor INTO l FROM public.order_lines y WHERE y.store_id = NEW.store_id AND y.id = NEW.line_id;
  IF NOT FOUND OR l.order_id <> r.order_id THEN
    RAISE EXCEPTION 'payments.refund_line_exceeds: a line refunded belongs to the order refunded' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(z.quantity), 0)::bigint INTO earlier FROM public.order_refund_lines z WHERE z.store_id = NEW.store_id AND z.line_id = NEW.line_id;
  IF earlier + NEW.quantity > l.quantity THEN
    RAISE EXCEPTION 'payments.refund_line_exceeds: more of a line refunded than was ordered' USING ERRCODE = 'check_violation';
  END IF;
  IF r.return_id IS NULL THEN
    expected := l.unit_price_minor * NEW.quantity;
  ELSE
    expected := public.order_line_net_amount(NEW.store_id, NEW.line_id, earlier::integer, NEW.quantity);
  END IF;
  IF NEW.amount_minor <> expected THEN
    RAISE EXCEPTION 'payments.refund_line_amount: a line is refunded at its unit price times the quantity (a return at its net value)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION payment_transactions_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  o record;
  captured bigint;
  corrected bigint;
  refunded bigint;
  for_return boolean;
BEGIN
  SELECT x.total_minor, x.currency INTO o FROM public.orders x WHERE x.store_id = NEW.store_id AND x.id = NEW.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payments.ledger_exceeds: the order of this row is not in this store' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.currency <> o.currency THEN
    RAISE EXCEPTION 'payments.ledger_exceeds: a row is in the currency of its order' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.payment_transactions t WHERE t.store_id = NEW.store_id AND t.provider = NEW.provider AND t.idempotency_key = NEW.idempotency_key) THEN
    RETURN NEW;
  END IF;
  SELECT coalesce(sum(t.amount_minor) FILTER (WHERE t.kind = 'capture'), 0)::bigint,
         coalesce(sum(t.amount_minor) FILTER (WHERE t.kind = 'correction'), 0)::bigint,
         coalesce(sum(t.amount_minor) FILTER (WHERE t.kind = 'refund'), 0)::bigint
    INTO captured, corrected, refunded
    FROM public.payment_transactions t WHERE t.store_id = NEW.store_id AND t.order_id = NEW.order_id;
  IF NEW.kind = 'capture' THEN captured := captured + NEW.amount_minor;
  ELSIF NEW.kind = 'correction' THEN corrected := corrected + NEW.amount_minor;
  ELSE refunded := refunded + NEW.amount_minor;
  END IF;
  IF corrected > captured THEN
    RAISE EXCEPTION 'payments.ledger_exceeds: more corrected than captured' USING ERRCODE = 'check_violation';
  END IF;
  IF captured - corrected > o.total_minor THEN
    RAISE EXCEPTION 'payments.ledger_exceeds: more captured than the order total' USING ERRCODE = 'check_violation';
  END IF;
  IF refunded > captured - corrected THEN
    RAISE EXCEPTION 'payments.ledger_exceeds: more refunded than captured' USING ERRCODE = 'check_violation';
  END IF;
  -- A partial refund (one that has its own record) never takes the last of the money: that is cancel, return or back. A refund that
  -- belongs to a return is the return itself, and may be all that the lines and the shipping were paid.
  IF NEW.kind = 'refund' AND NEW.refund_id IS NOT NULL AND refunded >= captured - corrected THEN
    SELECT r.return_id IS NOT NULL INTO for_return FROM public.order_refunds r WHERE r.store_id = NEW.store_id AND r.id = NEW.refund_id;
    IF NOT coalesce(for_return, false) THEN
      RAISE EXCEPTION 'payments.refund_everything_by_action: refunding all of it is a cancel or a return' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- A return holds only what was delivered, once: over every return that is still alive (asked, approved, or received), a line's
-- quantity (what came back, for a received one) never exceeds what was delivered of it. Under the order's row lock, at COMMIT.
CREATE FUNCTION returns_check() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  the_return uuid;
  the_order uuid;
  bad record;
BEGIN
  IF TG_TABLE_NAME = 'returns' THEN the_return := coalesce(NEW.id, OLD.id); ELSE the_return := coalesce(NEW.return_id, OLD.return_id); END IF;
  SELECT r.order_id INTO the_order FROM public.returns r WHERE r.store_id = coalesce(NEW.store_id, OLD.store_id) AND r.id = the_return;
  IF the_order IS NULL THEN RETURN NULL; END IF;
  SELECT l.id INTO bad FROM public.order_lines l
   WHERE l.store_id = coalesce(NEW.store_id, OLD.store_id) AND l.order_id = the_order
     AND coalesce((SELECT sum(CASE WHEN r.status = 'received' THEN rl.received_quantity ELSE rl.quantity END)
                     FROM public.return_lines rl JOIN public.returns r ON r.store_id = rl.store_id AND r.id = rl.return_id
                    WHERE rl.store_id = l.store_id AND rl.order_line_id = l.id AND r.status <> 'refused'), 0)
         > coalesce((SELECT sum(sl.quantity) FROM public.shipment_lines sl JOIN public.shipments s ON s.store_id = sl.store_id AND s.id = sl.shipment_id
                      WHERE sl.store_id = l.store_id AND sl.order_line_id = l.id AND s.status = 'delivered'), 0)
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'returns.quantity_exceeds: more of a line is being returned than was delivered' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER returns_check AFTER INSERT OR UPDATE ON returns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION returns_check();
CREATE CONSTRAINT TRIGGER return_lines_check AFTER INSERT OR UPDATE ON return_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION returns_check();

-- Taking turns: a return is written under the order's row lock.
CREATE FUNCTION returns_lock() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM 1 FROM public.orders o WHERE o.store_id = NEW.store_id AND o.id = NEW.order_id FOR UPDATE;
  RETURN NEW;
END
$$;
CREATE TRIGGER returns_lock BEFORE INSERT ON returns FOR EACH ROW EXECUTE FUNCTION returns_lock();

-- A return moves forward only: asked, then approved or refused, then received. Its lines are written once, and what came back once.
CREATE FUNCTION returns_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.store_id <> OLD.store_id OR NEW.id <> OLD.id OR NEW.order_id <> OLD.order_id OR NEW.number <> OLD.number THEN
    RAISE EXCEPTION 'returns.immutable: what a return was made with does not change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT ((OLD.status = 'requested' AND NEW.status IN ('approved', 'refused')) OR (OLD.status = 'approved' AND NEW.status = 'received')) THEN
    RAISE EXCEPTION 'returns.transition_refused: % cannot become %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  NEW.version := OLD.version + 1;
  RETURN NEW;
END
$$;
CREATE TRIGGER returns_guard BEFORE UPDATE ON returns FOR EACH ROW EXECUTE FUNCTION returns_guard();

CREATE FUNCTION return_lines_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  r record;
  line_order uuid;
BEGIN
  SELECT x.status, x.order_id INTO r FROM public.returns x WHERE x.store_id = NEW.store_id AND x.id = NEW.return_id;
  SELECT y.order_id INTO line_order FROM public.order_lines y WHERE y.store_id = NEW.store_id AND y.id = NEW.order_line_id;
  IF line_order IS DISTINCT FROM r.order_id THEN
    RAISE EXCEPTION 'returns.line_foreign: a return holds lines of its own order only' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF r.status <> 'requested' OR NEW.received_quantity IS NOT NULL THEN
      RAISE EXCEPTION 'returns.lines_locked: the lines of a return are written when it is asked' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.quantity <> OLD.quantity OR NEW.order_line_id <> OLD.order_line_id OR NEW.return_id <> OLD.return_id OR OLD.received_quantity IS NOT NULL THEN
    RAISE EXCEPTION 'returns.lines_locked: what was asked, and what came back, are written once' USING ERRCODE = 'check_violation';
  ELSIF r.status <> 'approved' THEN
    RAISE EXCEPTION 'returns.lines_locked: what came back is written for an approved return' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER return_lines_guard BEFORE INSERT OR UPDATE ON return_lines FOR EACH ROW EXECUTE FUNCTION return_lines_guard();
