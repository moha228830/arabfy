-- Spec 18.6 (m23): how a discount's use is counted. The count is a column (coupons.used_count) moved by ONE
-- conditional UPDATE in the same statement that records the use, so two orders at once can never both take the last
-- use, and nothing reads the coupon first under a lock. Giving a use back moves the count down once, because the
-- row that holds the use is marked, never deleted, and a marked row is not marked again.
--
--   coupon_redemptions   one row per ORDER that holds discounts (as since m5): its released_at is the order's
--                        word, and the older code, the cancel path and the late payment of m19 still only move it.
--   discount_uses        one row per discount an order holds, written with the redemption, following its released_at.
--   discount_customer_uses   how many uses one phone holds of one discount, for the limit per customer.

CREATE TABLE discount_uses (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  coupon_id uuid NOT NULL,
  -- What this discount took off: a free delivery records the fee that did not have to be paid.
  amount_minor bigint NOT NULL,
  -- The shopper's phone as the order carries it (erase_shopper blanks it), for the limit per customer.
  phone text NOT NULL DEFAULT '',
  held_at timestamptz NOT NULL,
  released_at timestamptz,
  PRIMARY KEY (store_id, order_id, coupon_id),
  CONSTRAINT discount_uses_redemption_fkey FOREIGN KEY (store_id, order_id) REFERENCES coupon_redemptions (store_id, order_id),
  CONSTRAINT discount_uses_coupon_fkey FOREIGN KEY (store_id, coupon_id) REFERENCES coupons (store_id, id) ON DELETE RESTRICT,
  CONSTRAINT discount_uses_amount_check CHECK (amount_minor >= 0)
);
CREATE INDEX discount_uses_coupon_idx ON discount_uses (store_id, coupon_id) WHERE released_at IS NULL;

CREATE TABLE discount_customer_uses (
  store_id uuid NOT NULL REFERENCES stores (id),
  coupon_id uuid NOT NULL,
  phone text NOT NULL,
  used integer NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, coupon_id, phone),
  CONSTRAINT discount_customer_uses_coupon_fkey FOREIGN KEY (store_id, coupon_id) REFERENCES coupons (store_id, id) ON DELETE CASCADE,
  CONSTRAINT discount_customer_uses_check CHECK (used >= 0)
);

ALTER TABLE discount_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE discount_uses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON discount_uses
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE discount_customer_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE discount_customer_uses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON discount_customer_uses
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- Taking a use. Before the row goes in, ONE conditional UPDATE takes it from the coupon
-- (`used_count < max_uses`); no row changed means the limit was reached and the row is NOT inserted (the
-- INSERT ... RETURNING then answers nothing, and the application says which limit it was). A limit per customer is
-- taken the same way from the customer's own counter, and the first claim is undone if the second fails.
-- A migration sets `app.discount_backfill` to write rows that were counted already.
-- ---------------------------------------------------------------------------
CREATE FUNCTION discount_uses_claim() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  per_customer integer;
  taken integer;
BEGIN
  IF coalesce(current_setting('app.discount_backfill', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  UPDATE public.coupons SET used_count = used_count + 1
   WHERE store_id = NEW.store_id AND id = NEW.coupon_id AND (max_uses IS NULL OR used_count < max_uses)
  RETURNING per_customer_limit INTO per_customer;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF NEW.phone <> '' THEN
    INSERT INTO public.discount_customer_uses AS u (store_id, coupon_id, phone, used) VALUES (NEW.store_id, NEW.coupon_id, NEW.phone, 1)
    ON CONFLICT (store_id, coupon_id, phone) DO UPDATE SET used = u.used + 1 WHERE per_customer IS NULL OR u.used < per_customer
    RETURNING u.used INTO taken;
    IF taken IS NULL THEN
      UPDATE public.coupons SET used_count = used_count - 1 WHERE store_id = NEW.store_id AND id = NEW.coupon_id;
      RETURN NULL;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER discount_uses_claim BEFORE INSERT ON discount_uses FOR EACH ROW EXECUTE FUNCTION discount_uses_claim();

-- Giving a use back, and taking it again: only the moves of released_at count, once each.
CREATE FUNCTION discount_uses_moved() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.released_at IS NULL AND NEW.released_at IS NOT NULL THEN
    UPDATE public.coupons SET used_count = greatest(used_count - 1, 0) WHERE store_id = NEW.store_id AND id = NEW.coupon_id;
    UPDATE public.discount_customer_uses SET used = greatest(used - 1, 0) WHERE store_id = NEW.store_id AND coupon_id = NEW.coupon_id AND phone = NEW.phone AND NEW.phone <> '';
  ELSIF OLD.released_at IS NOT NULL AND NEW.released_at IS NULL THEN
    -- The shopper paid the price with the discount on it: the use counts again, past the limit if it must (m19).
    UPDATE public.coupons SET used_count = used_count + 1 WHERE store_id = NEW.store_id AND id = NEW.coupon_id;
    IF NEW.phone <> '' THEN
      INSERT INTO public.discount_customer_uses AS u (store_id, coupon_id, phone, used) VALUES (NEW.store_id, NEW.coupon_id, NEW.phone, 1)
      ON CONFLICT (store_id, coupon_id, phone) DO UPDATE SET used = u.used + 1;
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER discount_uses_moved AFTER UPDATE OF released_at ON discount_uses FOR EACH ROW EXECUTE FUNCTION discount_uses_moved();

-- The order's word moves its discounts: whoever sets or clears coupon_redemptions.released_at (the cancel path, the
-- return, the late payment, a migration) moves every use under it.
CREATE FUNCTION coupon_redemptions_moved() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.discount_uses SET released_at = NEW.released_at
   WHERE store_id = NEW.store_id AND order_id = NEW.order_id AND released_at IS DISTINCT FROM NEW.released_at;
  RETURN NULL;
END
$$;
CREATE TRIGGER coupon_redemptions_moved AFTER UPDATE OF released_at ON coupon_redemptions FOR EACH ROW EXECUTE FUNCTION coupon_redemptions_moved();

-- A redemption written by code that does not know the uses (the version of the application before this one, during a
-- rolling deploy, and the older tests) is mirrored into a use, and counted, without a limit check: whoever wrote it checked
-- the limit its own way. New code sets `app.discount_claims` to write the uses itself, each one through the claim above.
CREATE FUNCTION coupon_redemptions_mirror() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  who text;
  was text;
BEGIN
  IF coalesce(current_setting('app.discount_claims', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  SELECT o.phone INTO who FROM public.orders o WHERE o.store_id = NEW.store_id AND o.id = NEW.order_id;
  -- The claim is for new code; this use is counted below, and only while it is held.
  was := coalesce(current_setting('app.discount_backfill', true), '');
  PERFORM set_config('app.discount_backfill', 'on', true);
  INSERT INTO public.discount_uses (store_id, order_id, coupon_id, amount_minor, phone, held_at, released_at)
  VALUES (NEW.store_id, NEW.order_id, NEW.coupon_id, NEW.discount_amount, coalesce(who, ''), NEW.held_at, NEW.released_at)
  ON CONFLICT DO NOTHING;
  PERFORM set_config('app.discount_backfill', was, true);
  IF NEW.released_at IS NULL THEN
    UPDATE public.coupons SET used_count = used_count + 1 WHERE store_id = NEW.store_id AND id = NEW.coupon_id;
    IF coalesce(who, '') <> '' THEN
      INSERT INTO public.discount_customer_uses AS u (store_id, coupon_id, phone, used) VALUES (NEW.store_id, NEW.coupon_id, who, 1)
      ON CONFLICT (store_id, coupon_id, phone) DO UPDATE SET used = u.used + 1;
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER coupon_redemptions_mirror AFTER INSERT ON coupon_redemptions FOR EACH ROW EXECUTE FUNCTION coupon_redemptions_mirror();

-- ---------------------------------------------------------------------------
-- What exists today: each redemption becomes a use of its coupon, and the counts are set from the rows.
-- Row level security applies to the owner too, so each store is entered in turn. Can run again.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  made record;
BEGIN
  PERFORM set_config('app.discount_backfill', 'on', true);
  FOR made IN SELECT s.id FROM public.stores s LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    INSERT INTO public.discount_uses (store_id, order_id, coupon_id, amount_minor, phone, held_at, released_at)
    SELECT r.store_id, r.order_id, r.coupon_id, r.discount_amount, coalesce(o.phone, ''), r.held_at, r.released_at
      FROM public.coupon_redemptions r
      LEFT JOIN public.orders o ON o.store_id = r.store_id AND o.id = r.order_id
     WHERE r.store_id = made.id
    ON CONFLICT DO NOTHING;
    UPDATE public.coupons c SET used_count = (SELECT count(*) FROM public.discount_uses u WHERE u.store_id = c.store_id AND u.coupon_id = c.id AND u.released_at IS NULL)
     WHERE c.store_id = made.id;
    DELETE FROM public.discount_customer_uses WHERE store_id = made.id;
    INSERT INTO public.discount_customer_uses (store_id, coupon_id, phone, used)
    SELECT u.store_id, u.coupon_id, u.phone, count(*) FROM public.discount_uses u
     WHERE u.store_id = made.id AND u.released_at IS NULL AND u.phone <> '' GROUP BY u.store_id, u.coupon_id, u.phone;
  END LOOP;
  PERFORM set_config('app.discount_backfill', 'off', true);
END $$;
