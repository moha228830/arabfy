-- Spec 18.14 with 18.15 (m27, joined): the offer may not add a line to an order a gift card or loyalty points paid part
-- of. Their tenders were taken against the order's total when it was made; a bigger total would leave the amount paid on
-- delivery, the card's ledger and the points' share out of step. The offer's own guard (0213) is unchanged: this refuses
-- before it, for those orders only.
CREATE FUNCTION orders_offer_rewards_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF coalesce(current_setting('app.order_action', true), '') = 'offer_add'
     AND (EXISTS (SELECT 1 FROM public.order_gift_tenders g WHERE g.store_id = NEW.store_id AND g.order_id = NEW.id)
          OR EXISTS (SELECT 1 FROM public.loyalty_redemptions r WHERE r.store_id = NEW.store_id AND r.order_id = NEW.id)) THEN
    RAISE EXCEPTION 'offers.paid_with_rewards: a gift card or points paid part of this order' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Named to sort before orders_guard_update, so its message is the one the caller sees.
CREATE TRIGGER orders_aa_offer_rewards_guard BEFORE UPDATE OF subtotal_minor, total_minor ON orders
  FOR EACH ROW EXECUTE FUNCTION orders_offer_rewards_guard();
