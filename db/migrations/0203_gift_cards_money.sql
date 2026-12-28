-- Spec 18.14 (m27 part A): the functions and triggers of gift card money (tables in 0200). Adds only.

CREATE FUNCTION m27a_append_only() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'giftcards.ledger_immutable: a ledger row is added, never changed or removed' USING ERRCODE = 'check_violation';
END
$$;
CREATE TRIGGER gift_card_ledger_immutable BEFORE UPDATE OR DELETE ON gift_card_ledger FOR EACH ROW EXECUTE FUNCTION m27a_append_only();

CREATE FUNCTION m27a_order_gift_line() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.gift_card_products p WHERE p.store_id = NEW.store_id AND p.product_id = NEW.product_id) THEN
    INSERT INTO public.order_gift_lines (store_id, order_id, line_id) VALUES (NEW.store_id, NEW.order_id, NEW.id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER m27a_order_gift_line AFTER INSERT ON order_lines FOR EACH ROW EXECUTE FUNCTION m27a_order_gift_line();

CREATE FUNCTION gift_cents_of_lines(p_store uuid, p_order uuid) RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(sum(l.line_total_minor), 0)::bigint FROM public.order_gift_lines g
    JOIN public.order_lines l ON l.store_id = g.store_id AND l.id = g.line_id
   WHERE g.store_id = p_store AND g.order_id = p_order
$$;

-- The one way money goes back to the cards of an order: at most p_amount (NULL: everything still out), oldest card first.
-- A card that has expired is made valid for ninety days more: money that is the shopper's must be spendable.
CREATE FUNCTION gift_card_give_back(p_store uuid, p_order uuid, p_amount bigint, p_kind text, p_actor_kind text, p_actor_id text, p_at timestamptz)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  t record;
  remaining bigint := p_amount;
  part bigint;
  total bigint := 0;
BEGIN
  FOR t IN SELECT * FROM public.order_gift_tenders x
            WHERE x.store_id = p_store AND x.order_id = p_order AND x.amount_minor > x.returned_minor
            ORDER BY x.gift_card_id FOR UPDATE
  LOOP
    part := t.amount_minor - t.returned_minor;
    IF remaining IS NOT NULL THEN part := least(part, remaining); END IF;
    EXIT WHEN part <= 0;
    UPDATE public.order_gift_tenders SET returned_minor = returned_minor + part
     WHERE store_id = p_store AND order_id = p_order AND gift_card_id = t.gift_card_id;
    UPDATE public.gift_cards
       SET balance_minor = balance_minor + part,
           expires_at = CASE WHEN expires_at IS NOT NULL AND expires_at <= p_at THEN p_at + interval '90 days' ELSE expires_at END
     WHERE store_id = p_store AND id = t.gift_card_id;
    INSERT INTO public.gift_card_ledger (store_id, gift_card_id, kind, amount_minor, order_id, actor_kind, actor_id, at)
    VALUES (p_store, t.gift_card_id, p_kind, part, p_order, p_actor_kind, p_actor_id, p_at);
    total := total + part;
    IF remaining IS NOT NULL THEN remaining := remaining - part; END IF;
  END LOOP;
  RETURN total;
END
$$;
GRANT EXECUTE ON FUNCTION gift_card_give_back(uuid, uuid, bigint, text, text, text, timestamptz) TO arabfy_app;
GRANT EXECUTE ON FUNCTION gift_cents_of_lines(uuid, uuid) TO arabfy_app, arabfy_platform;

ALTER TABLE payment_transactions ADD COLUMN gift_minor bigint NOT NULL DEFAULT 0;
ALTER TABLE payment_transactions ADD CONSTRAINT payment_transactions_gift_check CHECK (gift_minor >= 0 AND gift_minor <= amount_minor);

-- After the m19 guard by name (which has locked the order row). Gift card money refunded is at most gift card money captured, and the
-- other money at most the other money captured; a refund of gift card money goes back to the cards, in this same statement.
CREATE FUNCTION payment_transactions_tender_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  gift_net bigint;
  other_net bigint;
  given bigint;
BEGIN
  -- An order no card paid for has one tender, and the m19 guard already holds it.
  IF NEW.kind <> 'capture' AND (NEW.gift_minor > 0 OR EXISTS (
      SELECT 1 FROM public.payment_transactions g WHERE g.store_id = NEW.store_id AND g.order_id = NEW.order_id AND g.gift_minor > 0)) THEN
    SELECT coalesce(sum(CASE t.kind WHEN 'capture' THEN t.gift_minor ELSE -t.gift_minor END), 0)::bigint,
           coalesce(sum(CASE t.kind WHEN 'capture' THEN t.amount_minor - t.gift_minor ELSE -(t.amount_minor - t.gift_minor) END), 0)::bigint
      INTO gift_net, other_net
      FROM public.payment_transactions t WHERE t.store_id = NEW.store_id AND t.order_id = NEW.order_id;
    IF NEW.gift_minor > gift_net OR NEW.amount_minor - NEW.gift_minor > other_net THEN
      RAISE EXCEPTION 'payments.ledger_exceeds: more given back to a tender than it paid' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER payment_transactions_tender_guard BEFORE INSERT ON payment_transactions FOR EACH ROW EXECUTE FUNCTION payment_transactions_tender_guard();

CREATE FUNCTION payment_transactions_gift_back() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.kind = 'refund' AND NEW.gift_minor > 0 THEN
    IF public.gift_card_give_back(NEW.store_id, NEW.order_id, NEW.gift_minor, 'refund', NEW.actor_kind, NEW.actor_id, NEW.at) <> NEW.gift_minor THEN
      RAISE EXCEPTION 'payments.ledger_exceeds: the cards of this order did not pay that much' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER payment_transactions_gift_back AFTER INSERT ON payment_transactions FOR EACH ROW EXECUTE FUNCTION payment_transactions_gift_back();

-- An order paid wholly by gift card has nothing for a gateway to give back.
CREATE OR REPLACE FUNCTION payment_refund_forward_queue() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.kind = 'refund' AND NEW.provider = 'card' AND NEW.amount_minor > NEW.gift_minor THEN
    INSERT INTO public.payment_refund_forwards (store_id, ledger_id, order_id, next_attempt_at, created_at)
    VALUES (NEW.store_id, NEW.id, NEW.order_id, NEW.at, NEW.at);
  END IF;
  RETURN NEW;
END
$$;

-- A gift card order that ends, or whose payment is taken back, disables the cards it bought; spent money cannot be taken back, so
-- then the move itself is refused.
CREATE FUNCTION m27a_orders_bought_cards() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF (NEW.status IN ('rejected', 'expired', 'cancelled', 'returned') AND OLD.status <> NEW.status)
     OR (OLD.payment_status = 'collected' AND NEW.payment_status <> 'collected') THEN
    PERFORM 1 FROM public.gift_cards c WHERE c.store_id = NEW.store_id AND c.order_id = NEW.id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.gift_cards c WHERE c.store_id = NEW.store_id AND c.order_id = NEW.id AND c.balance_minor < c.initial_minor) THEN
      RAISE EXCEPTION 'giftcards.already_spent: a gift card bought by this order was already used' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.gift_cards SET status = 'disabled', disabled_reason = 'order', mail_state = CASE mail_state WHEN 'due' THEN 'none' ELSE mail_state END
     WHERE store_id = NEW.store_id AND order_id = NEW.id AND status = 'active';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER m27a_orders_bought_cards AFTER UPDATE OF status, payment_status ON orders FOR EACH ROW EXECUTE FUNCTION m27a_orders_bought_cards();

-- A gift card is given back by cancelling or returning the order, never line by line.
CREATE FUNCTION m27a_refund_gift_line() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.order_gift_lines g WHERE g.store_id = NEW.store_id AND g.line_id = NEW.line_id) THEN
    RAISE EXCEPTION 'giftcards.line_not_refundable: a gift card is not refunded line by line' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER m27a_refund_gift_line BEFORE INSERT ON order_refund_lines FOR EACH ROW EXECUTE FUNCTION m27a_refund_gift_line();

-- Erasing a shopper (spec 18.6) makes their customer row erased; what the merchant wrote about their cards goes with it.
CREATE FUNCTION m27a_erase_cards() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.gift_cards SET note = '', customer_id = NULL WHERE store_id = NEW.store_id AND customer_id = NEW.id;
  RETURN NULL;
END
$$;
CREATE TRIGGER m27a_erase_cards AFTER UPDATE OF erased_at ON customers FOR EACH ROW
  WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL) EXECUTE FUNCTION m27a_erase_cards();

-- What is left of the goods of an order after what was given back: what the shopper paid for goods, after discounts, without
-- delivery, tax or gift cards. Nothing for an order that ended or whose money all went back. Loyalty and commissions read it.
CREATE FUNCTION m27a_order_kept(p_store uuid, p_order uuid) RETURNS bigint
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  o record;
  gift bigint;
  base bigint;
  goods bigint;
  back bigint;
BEGIN
  SELECT * INTO o FROM public.orders x WHERE x.store_id = p_store AND x.id = p_order;
  IF NOT FOUND OR o.status IN ('rejected', 'expired', 'cancelled', 'returned') OR o.payment_status = 'refunded' THEN RETURN 0; END IF;
  gift := public.gift_cents_of_lines(p_store, p_order);
  base := greatest(o.subtotal_minor - o.discount_minor - gift - CASE WHEN o.tax_registered AND o.tax_inclusive THEN
            (SELECT coalesce(sum(l.tax_minor), 0)::bigint FROM public.order_lines l WHERE l.store_id = p_store AND l.order_id = p_order) ELSE 0 END, 0);
  goods := greatest(o.total_minor - o.delivery_minor - o.cod_fee_minor - gift
             - CASE WHEN o.tax_registered AND NOT o.tax_inclusive THEN o.tax_delivery_minor + o.tax_cod_fee_minor ELSE 0 END, 0);
  SELECT coalesce(sum(r.amount_minor - r.shipping_minor), 0)::bigint INTO back FROM public.order_refunds r WHERE r.store_id = p_store AND r.order_id = p_order;
  IF back = 0 THEN RETURN base; END IF;
  IF goods = 0 OR back >= goods THEN RETURN 0; END IF;
  RETURN round(base::numeric * (goods - back) / goods)::bigint;
END
$$;
GRANT EXECUTE ON FUNCTION m27a_order_kept(uuid, uuid) TO arabfy_app, arabfy_platform;

