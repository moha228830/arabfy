-- Spec 18.6 (m23): the customer. One row per phone number per store; the phone is the one orders carry
-- (normalised by phone.ts before it is written), so "0101…", "+20101…" and "٠١٠١…" are one customer.
-- A customer is made, or matched, by the database itself when an order is inserted (orders_guard_insert),
-- so no path that makes an order can skip it: the storefront's, and the late payment of m19.
--
-- Expand only: new tables, one nullable column on orders, two functions replaced in place. The
-- version still running writes orders without a customer and the guard gives them one.
--
-- What is kept here is what a merchant says about a person (notes, tags, consent) and what the
-- order carried (name, email, addresses). The counts and the money (orders, spent, last order) are
-- never stored: they are read from the orders, so they cannot drift.

CREATE TABLE customers (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  phone text NOT NULL,
  name text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  language text NOT NULL DEFAULT 'ar',
  notes text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  -- Never assumed: 'unknown' until a person says yes or no, and then when and from where.
  marketing_consent text NOT NULL DEFAULT 'unknown',
  marketing_consent_at timestamptz,
  marketing_consent_source text,
  -- Set once by erase_shopper: the row stays (the orders point at it) with nothing personal left in it.
  erased_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT customers_phone_check CHECK (phone ~ '^\+[0-9]{8,15}$'),
  CONSTRAINT customers_text_check CHECK (char_length(name) <= 120 AND char_length(email) <= 254 AND char_length(notes) <= 4000),
  CONSTRAINT customers_language_check CHECK (language IN ('ar', 'en')),
  CONSTRAINT customers_tags_check CHECK (cardinality(tags) <= 30),
  CONSTRAINT customers_consent_check CHECK (
    marketing_consent IN ('unknown', 'yes', 'no')
    AND ((marketing_consent = 'unknown') = (marketing_consent_at IS NULL AND marketing_consent_source IS NULL))
    AND (marketing_consent_source IS NULL OR marketing_consent_source IN ('merchant', 'checkout', 'import'))
  )
);
-- One live customer per phone in a store. An erased one gives its number up.
CREATE UNIQUE INDEX customers_phone_key ON customers (store_id, phone) WHERE erased_at IS NULL;
CREATE INDEX customers_list_idx ON customers (store_id, created_at DESC, id);

-- Every address a customer has used, each once, however many orders used it.
CREATE TABLE customer_addresses (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL,
  -- md5 of the city, line 1 and line 2 as written, lower-cased and squeezed: what makes two orders one address.
  address_key text NOT NULL,
  city text NOT NULL,
  line1 text NOT NULL,
  line2 text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  first_used_at timestamptz NOT NULL,
  last_used_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT customer_addresses_customer_fkey FOREIGN KEY (store_id, customer_id) REFERENCES customers (store_id, id),
  CONSTRAINT customer_addresses_key UNIQUE (store_id, customer_id, address_key),
  CONSTRAINT customer_addresses_text_check CHECK (char_length(city) <= 120 AND char_length(line1) <= 300 AND char_length(line2) <= 300 AND char_length(notes) <= 1000)
);
CREATE INDEX customer_addresses_key_idx ON customer_addresses (store_id, address_key);

-- A rule the merchant wrote, read when the list is asked (CUS-4). Rules are a small object; the application checks its shape.
CREATE TABLE customer_segments (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  rules jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT customer_segments_name_check CHECK (btrim(name) <> '' AND char_length(name) <= 80),
  CONSTRAINT customer_segments_rules_check CHECK (jsonb_typeof(rules) = 'object')
);
CREATE UNIQUE INDEX customer_segments_name_key ON customer_segments (store_id, lower(name));

ALTER TABLE orders ADD COLUMN customer_id uuid;
ALTER TABLE orders ADD CONSTRAINT orders_customer_fkey FOREIGN KEY (store_id, customer_id) REFERENCES customers (store_id, id);
CREATE INDEX orders_customer_idx ON orders (store_id, customer_id, created_at DESC) WHERE customer_id IS NOT NULL;

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customers
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE customer_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_addresses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customer_addresses
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE customer_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_segments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customer_segments
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- The key of an address: the same words in another case or with extra spaces are the same place.
-- ---------------------------------------------------------------------------
CREATE FUNCTION m23_address_key(p_city text, p_line1 text, p_line2 text) RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT md5(lower(regexp_replace(btrim(p_city), '\s+', ' ', 'g')) || '|' || lower(regexp_replace(btrim(p_line1), '\s+', ' ', 'g')) || '|' || lower(regexp_replace(btrim(p_line2), '\s+', ' ', 'g')))
$$;
GRANT EXECUTE ON FUNCTION m23_address_key(text, text, text) TO arabfy_app, arabfy_platform;
-- What "the same address" is looked up by (the risk of an address shared with returned orders, CUS-8).
CREATE INDEX order_addresses_key_idx ON order_addresses (store_id, m23_address_key(city, line1, line2));

-- ---------------------------------------------------------------------------
-- An order is born with its customer: found by phone, or made. The same statement serves two orders that
-- arrive together (the second waits for the first row and takes it), so a phone never has two customers.
-- The details the order carries are the freshest ones; a blank never wipes a name or an email.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION orders_guard_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  counter bigint;
BEGIN
  IF NEW.status <> 'pending_confirmation' OR NEW.fulfilment_status <> 'unfulfilled' OR NEW.payment_status <> 'pending'
     OR NEW.delivery_attempts <> 0 OR NEW.version <> 1 OR NEW.refund_minor IS NOT NULL OR NEW.restocked THEN
    RAISE EXCEPTION 'orders.initial_state: an order is born waiting for confirmation, unfulfilled, unpaid' USING ERRCODE = 'check_violation';
  END IF;
  SELECT c.last_number INTO counter FROM public.order_counters c WHERE c.store_id = NEW.store_id;
  IF counter IS NULL OR NEW.number <> counter THEN
    RAISE EXCEPTION 'orders.number_invalid: the number is the counter''s, taken in this transaction' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.confirm_deadline <= NEW.created_at THEN
    RAISE EXCEPTION 'orders.deadline_invalid: the time to confirm ends after the order is made' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.customer_id IS NULL THEN
    INSERT INTO public.customers AS c (store_id, phone, name, email, language, created_at, updated_at)
    VALUES (NEW.store_id, NEW.phone, NEW.contact_name, NEW.contact_email, NEW.language, NEW.created_at, NEW.created_at)
    ON CONFLICT (store_id, phone) WHERE erased_at IS NULL DO UPDATE
      SET name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE c.name END,
          email = CASE WHEN EXCLUDED.email <> '' THEN EXCLUDED.email ELSE c.email END,
          language = EXCLUDED.language,
          updated_at = greatest(c.updated_at, EXCLUDED.updated_at)
    RETURNING c.id INTO NEW.customer_id;
  END IF;
  RETURN NEW;
END
$$;

-- What an order was placed with does not change, and neither does who placed it: a link, once made, stays.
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
     OR (OLD.customer_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id) THEN
    RAISE EXCEPTION 'orders.immutable: what an order was placed with does not change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- The address of an order joins its customer's addresses, once. Written after the order's address row, which the
-- order's own transaction inserts right after the order.
CREATE FUNCTION m23_order_address_after_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  who uuid;
  at timestamptz;
BEGIN
  SELECT o.customer_id, o.created_at INTO who, at FROM public.orders o WHERE o.store_id = NEW.store_id AND o.id = NEW.order_id;
  IF who IS NOT NULL THEN
    INSERT INTO public.customer_addresses AS a (store_id, customer_id, address_key, city, line1, line2, notes, first_used_at, last_used_at)
    VALUES (NEW.store_id, who, public.m23_address_key(NEW.city, NEW.line1, NEW.line2), NEW.city, NEW.line1, NEW.line2, NEW.notes, at, at)
    ON CONFLICT (store_id, customer_id, address_key) DO UPDATE
      SET last_used_at = greatest(a.last_used_at, EXCLUDED.last_used_at),
          notes = CASE WHEN EXCLUDED.notes <> '' THEN EXCLUDED.notes ELSE a.notes END;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER m23_order_address_after_insert AFTER INSERT ON order_addresses FOR EACH ROW EXECUTE FUNCTION m23_order_address_after_insert();

-- ---------------------------------------------------------------------------
-- Links the orders placed before this milestone to their customers (CUS-5). It can run again: it makes
-- the customers that are missing, fills the link where it is empty, and adds the addresses that are not there.
-- The order's own guard (a new version and a new update time on every write) is off while it runs: this is no
-- change anyone made, and `updated_at` tells a late order. Row level security applies to the owner too, so each
-- store is entered in turn. Not granted to the application: only the migrator, and a person who runs it.
-- ---------------------------------------------------------------------------
CREATE FUNCTION customers_backfill() RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  made record;
  linked integer := 0;
  n integer;
  erased uuid;
BEGIN
  ALTER TABLE public.orders DISABLE TRIGGER orders_guard_update;
  FOR made IN SELECT s.id FROM public.stores s LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    INSERT INTO public.customers (store_id, phone, name, email, language, created_at, updated_at)
    SELECT o.store_id, o.phone,
           (array_agg(o.contact_name ORDER BY o.created_at DESC, o.id DESC))[1],
           coalesce((array_agg(o.contact_email ORDER BY o.created_at DESC, o.id DESC) FILTER (WHERE o.contact_email <> ''))[1], ''),
           (array_agg(o.language ORDER BY o.created_at DESC, o.id DESC))[1],
           min(o.created_at), max(o.created_at)
      FROM public.orders o
     WHERE o.store_id = made.id AND o.customer_id IS NULL AND o.phone <> '+00000000'
     GROUP BY o.store_id, o.phone
    ON CONFLICT (store_id, phone) WHERE erased_at IS NULL DO NOTHING;

    UPDATE public.orders o SET customer_id = c.id
      FROM public.customers c
     WHERE o.store_id = made.id AND o.customer_id IS NULL AND c.store_id = o.store_id AND c.phone = o.phone AND c.erased_at IS NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    linked := linked + n;

    -- Orders whose shopper was erased: one nameless customer stands for them all.
    IF EXISTS (SELECT 1 FROM public.orders o WHERE o.store_id = made.id AND o.customer_id IS NULL) THEN
      SELECT c.id INTO erased FROM public.customers c WHERE c.store_id = made.id AND c.erased_at IS NOT NULL ORDER BY c.created_at, c.id LIMIT 1;
      IF erased IS NULL THEN
        INSERT INTO public.customers (store_id, phone, name, erased_at) VALUES (made.id, '+00000000', '—', now()) RETURNING id INTO erased;
      END IF;
      UPDATE public.orders o SET customer_id = erased WHERE o.store_id = made.id AND o.customer_id IS NULL;
      GET DIAGNOSTICS n = ROW_COUNT;
      linked := linked + n;
    END IF;

    INSERT INTO public.customer_addresses AS a (store_id, customer_id, address_key, city, line1, line2, notes, first_used_at, last_used_at)
    SELECT o.store_id, o.customer_id, public.m23_address_key(ad.city, ad.line1, ad.line2),
           (array_agg(ad.city ORDER BY o.created_at DESC))[1], (array_agg(ad.line1 ORDER BY o.created_at DESC))[1],
           (array_agg(ad.line2 ORDER BY o.created_at DESC))[1], coalesce((array_agg(ad.notes ORDER BY o.created_at DESC) FILTER (WHERE ad.notes <> ''))[1], ''),
           min(o.created_at), max(o.created_at)
      FROM public.orders o
      JOIN public.order_addresses ad ON ad.store_id = o.store_id AND ad.order_id = o.id
      JOIN public.customers c ON c.store_id = o.store_id AND c.id = o.customer_id AND c.erased_at IS NULL
     WHERE o.store_id = made.id AND ad.city <> '—'
     GROUP BY o.store_id, o.customer_id, public.m23_address_key(ad.city, ad.line1, ad.line2)
    ON CONFLICT (store_id, customer_id, address_key) DO NOTHING;
  END LOOP;
  ALTER TABLE public.orders ENABLE TRIGGER orders_guard_update;
  RETURN linked;
END
$$;
REVOKE ALL ON FUNCTION customers_backfill() FROM PUBLIC;

SELECT customers_backfill();
