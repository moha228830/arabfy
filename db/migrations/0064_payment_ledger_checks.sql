-- PAY-3 (spec 18.3): an order's payment status follows its ledger, and the database says so.
-- `payment_ledger_problem` is the SQL twin of `ledgerProblems` in src/modules/orders/domain/ledger.ts: the same rules,
-- in the same words. Two checks use it:
--   * at COMMIT (a deferred constraint trigger on orders and on payment_transactions): the status and the rows agree,
--     so hand-written SQL that sets `collected` without a capture, or writes a refund the status does not know, fails;
--   * at each insert (a plain trigger that first locks the order row): the net capture never exceeds the total and the
--     refunds never exceed the net capture, so two writers at once cannot both pass.
-- Runs as arabfy_migrator. The backfill (0063) ran first, so no order that exists fails the check.

CREATE FUNCTION payment_ledger_problem(p_store uuid, p_order uuid) RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  o record;
  captured bigint;
  corrected bigint;
  refunded bigint;
  net bigint;
BEGIN
  SELECT x.payment_status, x.total_minor INTO o FROM public.orders x WHERE x.store_id = p_store AND x.id = p_order;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(sum(t.amount_minor) FILTER (WHERE t.kind = 'capture'), 0)::bigint,
         coalesce(sum(t.amount_minor) FILTER (WHERE t.kind = 'correction'), 0)::bigint,
         coalesce(sum(t.amount_minor) FILTER (WHERE t.kind = 'refund'), 0)::bigint
    INTO captured, corrected, refunded
    FROM public.payment_transactions t WHERE t.store_id = p_store AND t.order_id = p_order;
  net := captured - corrected;
  IF corrected > captured THEN RETURN 'more corrected than captured'; END IF;
  IF net > o.total_minor THEN RETURN 'more captured than the order total'; END IF;
  IF refunded > net THEN RETURN 'more refunded than captured'; END IF;
  IF o.payment_status = 'collected' AND net <> o.total_minor THEN RETURN 'collected but the net capture is not the total'; END IF;
  IF o.payment_status IN ('pending', 'voided') AND (net <> 0 OR refunded <> 0) THEN RETURN o.payment_status || ' but money is captured or refunded'; END IF;
  IF o.payment_status = 'refunded' AND o.total_minor > 0 AND (net = 0 OR refunded = 0) THEN RETURN 'refunded without a capture and a refund'; END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION payment_ledger_deferred() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  the_order uuid;
  problem text;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN the_order := NEW.id; ELSE the_order := NEW.order_id; END IF;
  problem := public.payment_ledger_problem(NEW.store_id, the_order);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'payments.ledger_mismatch: %', problem USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER orders_ledger_check AFTER UPDATE OF payment_status, total_minor ON orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_ledger_deferred();
CREATE CONSTRAINT TRIGGER payment_transactions_ledger_check AFTER INSERT ON payment_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_ledger_deferred();

-- The order row is locked first, so every writer of one order's money takes turns; the sums then include the new row.
CREATE FUNCTION payment_transactions_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  o record;
  captured bigint;
  corrected bigint;
  refunded bigint;
BEGIN
  SELECT x.total_minor, x.currency INTO o FROM public.orders x WHERE x.store_id = NEW.store_id AND x.id = NEW.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payments.ledger_exceeds: the order of this row is not in this store' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.currency <> o.currency THEN
    RAISE EXCEPTION 'payments.ledger_exceeds: a row is in the currency of its order' USING ERRCODE = 'check_violation';
  END IF;
  -- The same key again is a repeat: the unique key turns it away (or ON CONFLICT DO NOTHING keeps it out), so it is not counted.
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
  -- A partial refund (one that has its own record) never takes the last of the money: that is cancel, return or back.
  IF NEW.kind = 'refund' AND NEW.refund_id IS NOT NULL AND refunded >= captured - corrected THEN
    RAISE EXCEPTION 'payments.refund_everything_by_action: refunding all of it is a cancel or a return' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER payment_transactions_guard BEFORE INSERT ON payment_transactions
  FOR EACH ROW EXECUTE FUNCTION payment_transactions_guard();

-- The checks run as the caller (row level security applies), which calls the function for the order it just wrote.
GRANT EXECUTE ON FUNCTION payment_ledger_problem(uuid, uuid) TO arabfy_app, arabfy_platform;
