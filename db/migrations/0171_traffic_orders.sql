-- Spec 18.11 (m25 part B): an order remembers the session it was placed from. The checkout names the cart for the order's
-- transaction (app.traffic_cart); the database copies the cart's session, source and campaign onto the order, so no
-- caller can write them, and they never change. Orders made any other way (the panel, an app, an old order) have none.
ALTER TABLE orders ADD COLUMN traffic_session_id uuid;
ALTER TABLE orders ADD COLUMN traffic_source text;
ALTER TABLE orders ADD COLUMN utm_source text;
ALTER TABLE orders ADD COLUMN utm_medium text;
ALTER TABLE orders ADD COLUMN utm_campaign text;

-- After orders_guard_insert by name, so it sees the row that function made.
CREATE FUNCTION m25_orders_attribute() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  cart uuid := NULLIF(current_setting('app.traffic_cart', true), '')::uuid;
  t record;
BEGIN
  NEW.traffic_session_id := NULL;
  NEW.traffic_source := NULL;
  NEW.utm_source := NULL;
  NEW.utm_medium := NULL;
  NEW.utm_campaign := NULL;
  IF cart IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT c.session_id, c.source, c.utm_source, c.utm_medium, c.utm_campaign INTO t
    FROM public.traffic_carts c WHERE c.store_id = NEW.store_id AND c.cart_id = cart;
  IF FOUND THEN
    NEW.traffic_session_id := t.session_id;
    NEW.traffic_source := t.source;
    NEW.utm_source := NULLIF(t.utm_source, '');
    NEW.utm_medium := NULLIF(t.utm_medium, '');
    NEW.utm_campaign := NULLIF(t.utm_campaign, '');
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_m25_attribute BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION m25_orders_attribute();

CREATE FUNCTION m25_orders_traffic_event() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.traffic_session_id IS NOT NULL THEN
    INSERT INTO public.traffic_order_events (store_id, order_id, session_id, at)
    VALUES (NEW.store_id, NEW.id, NEW.traffic_session_id, NEW.created_at)
    ON CONFLICT (store_id, order_id) DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER m25_orders_traffic_event AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION m25_orders_traffic_event();

-- The newest orders_guard_snapshot (0080), whole, with the session, the source and the campaign added.
CREATE OR REPLACE FUNCTION orders_guard_snapshot() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF (OLD.zone_name_ar <> '' AND NEW.zone_name_ar <> OLD.zone_name_ar)
     OR (OLD.zone_name_en <> '' AND NEW.zone_name_en <> OLD.zone_name_en)
     OR (OLD.zone_fee_minor IS NOT NULL AND NEW.zone_fee_minor IS DISTINCT FROM OLD.zone_fee_minor)
     OR (OLD.payment_method_name_ar <> '' AND NEW.payment_method_name_ar <> OLD.payment_method_name_ar)
     OR (OLD.payment_method_name_en <> '' AND NEW.payment_method_name_en <> OLD.payment_method_name_en)
     OR (OLD.customer_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id)
     OR NEW.traffic_session_id IS DISTINCT FROM OLD.traffic_session_id OR NEW.traffic_source IS DISTINCT FROM OLD.traffic_source
     OR NEW.utm_source IS DISTINCT FROM OLD.utm_source OR NEW.utm_medium IS DISTINCT FROM OLD.utm_medium OR NEW.utm_campaign IS DISTINCT FROM OLD.utm_campaign THEN
    RAISE EXCEPTION 'orders.immutable: what an order was placed with does not change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
