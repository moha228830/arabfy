-- m4 catalog, the write side (spec 9.1, 9.2, 9.3, 15.1; CAT-3 to CAT-7, PLT-7).
-- Runs as arabfy_migrator. Backward-compatible by construction (spec 6): it adds
-- columns, tables and functions to 0003 and renames nothing, so the storefront
-- views and the pub_* readers keep reading what they read.
--
-- What lives here, in the database, so no code path can get around it:
--   * a SKU is unique in a store, however it is cased;
--   * a product has at most 100 variants (the 101st is refused, whoever inserts);
--   * an old product handle keeps redirecting to the product (CAT-7);
--   * stock is held per (variant, location) and never goes below zero (PLT-7);
--   * stock is taken by ONE atomic statement and variants are locked in the
--     order of their id, so two crossing orders cannot deadlock (CAT-3, CAT-4);
--   * every change of stock is a row in an append-only log.
--
-- Orders arrive in m5. The functions they call to take and give back stock are
-- here now: stock_reserve and stock_release. The spec has no separate "commit":
-- an order takes its stock when it is created (spec 10.2) and gives it back once
-- if it is rejected, expires or is cancelled (spec 9.2).

-- ---------------------------------------------------------------------------
-- Products: the search engine fields (spec 9.1) and the version events carry.
-- ---------------------------------------------------------------------------
ALTER TABLE catalog_products
  ADD COLUMN seo_title_ar text NOT NULL DEFAULT '',
  ADD COLUMN seo_title_en text NOT NULL DEFAULT '',
  ADD COLUMN seo_description_ar text NOT NULL DEFAULT '',
  ADD COLUMN seo_description_en text NOT NULL DEFAULT '',
  -- The entity version of product.changed (spec 15.1): one more for each change.
  ADD COLUMN version integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT catalog_products_version_check CHECK (version >= 1),
  ADD CONSTRAINT catalog_products_seo_check CHECK (
    char_length(seo_title_ar) <= 200 AND char_length(seo_title_en) <= 200
    AND char_length(seo_description_ar) <= 500 AND char_length(seo_description_en) <= 500
  );

-- ---------------------------------------------------------------------------
-- Options (spec 9.1): up to three per product, each a name and its values in
-- both languages. The values at one index are one value, said twice. The
-- storefront keeps reading catalog_products.option_names_* and the variants'
-- option_values_*; the use case writes both from this table.
-- ---------------------------------------------------------------------------
CREATE TABLE catalog_product_options (
  store_id uuid NOT NULL REFERENCES stores (id),
  product_id uuid NOT NULL,
  position smallint NOT NULL,
  name_ar text NOT NULL DEFAULT '',
  name_en text NOT NULL DEFAULT '',
  values_ar text[] NOT NULL,
  values_en text[] NOT NULL,
  PRIMARY KEY (store_id, product_id, position),
  FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE,
  CONSTRAINT catalog_product_options_position_check CHECK (position BETWEEN 0 AND 2),
  CONSTRAINT catalog_product_options_name_check CHECK (btrim(name_ar) <> '' OR btrim(name_en) <> ''),
  CONSTRAINT catalog_product_options_values_check CHECK (
    cardinality(values_ar) = cardinality(values_en) AND cardinality(values_ar) BETWEEN 1 AND 100
  )
);

-- ---------------------------------------------------------------------------
-- Variants: one SKU once per store; the same combination of values once per
-- product; at most 100 per product (CAT-5), held for every writer.
-- ---------------------------------------------------------------------------
ALTER TABLE catalog_variants
  ADD CONSTRAINT catalog_variants_sku_check CHECK (sku IS NULL OR (btrim(sku) <> '' AND char_length(sku) <= 100));

CREATE UNIQUE INDEX catalog_variants_sku_key ON catalog_variants (store_id, lower(sku)) WHERE sku IS NOT NULL;
-- A product without options has no combination to compare.
CREATE UNIQUE INDEX catalog_variants_combination_key
  ON catalog_variants (store_id, product_id, option_values_ar, option_values_en)
  WHERE cardinality(option_values_ar) > 0;

-- The product row is locked first: two writers adding variants to one product
-- take turns, so neither can slip past the count the other is about to raise.
CREATE FUNCTION catalog_variants_cap() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  have integer;
BEGIN
  SELECT p.variant_count INTO have
    FROM public.catalog_products p
   WHERE p.store_id = NEW.store_id AND p.id = NEW.product_id
     FOR NO KEY UPDATE;
  IF have >= 100 THEN
    RAISE EXCEPTION 'catalog.variant_cap: a product has at most 100 variants' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER catalog_variants_cap BEFORE INSERT ON catalog_variants
  FOR EACH ROW EXECUTE FUNCTION catalog_variants_cap();

-- ---------------------------------------------------------------------------
-- Handles that changed (spec 9.1, CAT-7). The old handle points at the PRODUCT,
-- so a handle changed twice lands on the latest one, never on a chain. The
-- trigger writes it, so no writer can change a handle and forget the redirect.
-- A live handle beats a redirect that used to be there.
-- ---------------------------------------------------------------------------
CREATE TABLE catalog_product_redirects (
  store_id uuid NOT NULL REFERENCES stores (id),
  old_handle text NOT NULL,
  product_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, old_handle),
  FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE,
  CONSTRAINT catalog_product_redirects_handle_check CHECK (old_handle ~ '^[^[:space:]/?#%]+$' AND char_length(old_handle) <= 200)
);
CREATE INDEX catalog_product_redirects_product_idx ON catalog_product_redirects (store_id, product_id);

CREATE FUNCTION catalog_products_redirect() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  DELETE FROM public.catalog_product_redirects r WHERE r.store_id = NEW.store_id AND r.old_handle = NEW.handle;
  IF TG_OP = 'UPDATE' AND OLD.handle <> NEW.handle THEN
    INSERT INTO public.catalog_product_redirects (store_id, old_handle, product_id, created_at)
      VALUES (NEW.store_id, OLD.handle, NEW.id, coalesce(NULLIF(current_setting('app.store_at', true), '')::timestamptz, now()))
      ON CONFLICT (store_id, old_handle) DO UPDATE SET product_id = EXCLUDED.product_id;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER catalog_products_redirect AFTER INSERT OR UPDATE OF handle ON catalog_products
  FOR EACH ROW EXECUTE FUNCTION catalog_products_redirect();

-- ---------------------------------------------------------------------------
-- Stock per (variant, location) (spec 9.2, PLT-7). A variant with NO level is not
-- tracked: its quantity is unlimited. catalog_variants.available stays what the
-- storefront views read: the sum of the levels, NULL when there are none. A
-- trigger keeps it so; nothing writes it by hand.
-- ---------------------------------------------------------------------------
CREATE TABLE inventory_levels (
  store_id uuid NOT NULL REFERENCES stores (id),
  variant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  -- The id and version make the level an entity events can name (inventory.low).
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  version integer NOT NULL DEFAULT 1,
  available integer NOT NULL,
  -- Stock at or below this raises inventory.low, once as it falls through.
  low_threshold integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, variant_id, location_id),
  CONSTRAINT inventory_levels_id_key UNIQUE (store_id, id),
  FOREIGN KEY (store_id, variant_id) REFERENCES catalog_variants (store_id, id) ON DELETE CASCADE,
  -- A location that still holds stock cannot be deleted.
  FOREIGN KEY (store_id, location_id) REFERENCES locations (store_id, id),
  CONSTRAINT inventory_levels_available_check CHECK (available >= 0 AND available <= 1000000000),
  CONSTRAINT inventory_levels_threshold_check CHECK (low_threshold >= 0 AND low_threshold <= 1000000000),
  CONSTRAINT inventory_levels_version_check CHECK (version >= 1)
);
CREATE INDEX inventory_levels_location_idx ON inventory_levels (store_id, location_id);

-- Holds the variant row first, then reads the sum: every writer of one variant's
-- stock takes turns here, so the total is never computed from a stale picture.
CREATE FUNCTION inventory_levels_sync() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  the_store uuid := coalesce(NEW.store_id, OLD.store_id);
  the_variant uuid := coalesce(NEW.variant_id, OLD.variant_id);
BEGIN
  PERFORM 1 FROM public.catalog_variants v WHERE v.store_id = the_store AND v.id = the_variant FOR NO KEY UPDATE;
  UPDATE public.catalog_variants v
     SET available = (SELECT sum(l.available)::integer FROM public.inventory_levels l
                       WHERE l.store_id = v.store_id AND l.variant_id = v.id)
   WHERE v.store_id = the_store AND v.id = the_variant;
  RETURN NULL;
END
$$;

CREATE TRIGGER inventory_levels_sync AFTER INSERT OR DELETE OR UPDATE OF available ON inventory_levels
  FOR EACH ROW EXECUTE FUNCTION inventory_levels_sync();

-- Every change of stock, append only (spec 9.2). The unique key makes the return
-- of an order's stock happen once, and an order take a variant once.
CREATE TABLE inventory_movements (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- No foreign keys: the history outlives the variant and the location.
  variant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  delta integer NOT NULL,
  available_after integer NOT NULL,
  reason text NOT NULL,
  order_id uuid,
  actor_kind text NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT inventory_movements_reason_check CHECK (reason IN ('set', 'reserve', 'release', 'untrack')),
  CONSTRAINT inventory_movements_order_check CHECK (order_id IS NOT NULL OR reason NOT IN ('reserve', 'release')),
  CONSTRAINT inventory_movements_after_check CHECK (available_after >= 0)
);
CREATE UNIQUE INDEX inventory_movements_order_key
  ON inventory_movements (store_id, order_id, variant_id, reason) WHERE order_id IS NOT NULL;
CREATE INDEX inventory_movements_variant_idx ON inventory_movements (store_id, variant_id, created_at);

REVOKE ALL ON inventory_movements FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT ON inventory_movements TO arabfy_app;

-- ---------------------------------------------------------------------------
-- Arabic search (spec 9.3, CAT-6). The folding function and the generated
-- column search_text are 0003's. Here the column is indexed with trigrams, so a
-- LIKE '%word%' on the folded text is served by the index. pg_trgm is created by
-- db/bootstrap.sql (the migrator may not create extensions); where it is absent
-- the search still works, by a scan, and the indexes are simply not made.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    EXECUTE 'CREATE INDEX catalog_products_search_trgm_idx ON catalog_products USING gin (search_text gin_trgm_ops)';
    EXECUTE 'CREATE INDEX catalog_variants_sku_trgm_idx ON catalog_variants USING gin (catalog_search_normalize(sku) gin_trgm_ops) WHERE sku IS NOT NULL';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- Row level security on every table above (spec 7.1).
-- ---------------------------------------------------------------------------
ALTER TABLE catalog_product_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_product_options FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_product_options
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE catalog_product_redirects ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_product_redirects FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_product_redirects
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE inventory_levels ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_levels FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_levels
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_movements
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- The stock functions. They run as the caller (so row level security applies,
-- and another store is invisible), read the store from the transaction, and
-- lock variant rows in the order of their id BEFORE touching any level: that is
-- the whole of the lock order (CAT-4), and it also makes the writers of one
-- variant take turns (CAT-3). The time and the actor come from the caller.
-- ---------------------------------------------------------------------------
CREATE FUNCTION stock_store() RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  the_store uuid := NULLIF(current_setting('app.store_id', true), '')::uuid;
BEGIN
  IF the_store IS NULL THEN
    RAISE EXCEPTION 'catalog.context: stock moves inside a store transaction' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN the_store;
END
$$;

-- Takes `quantities[i]` of `variants[i]` from one location (the store's default
-- when none is named), all of it or none. A variant named twice is summed. Each
-- row comes back with the level after the change, for the events.
CREATE FUNCTION stock_reserve(
  p_order uuid, p_location uuid, p_variants uuid[], p_quantities integer[],
  p_actor_kind text, p_actor_id text, p_at timestamptz
) RETURNS TABLE (
  out_variant uuid, out_location uuid, out_level uuid, out_version integer,
  out_available integer, out_threshold integer, out_quantity integer
)
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  the_store uuid := public.stock_store();
  the_location uuid := p_location;
  line record;
  lvl record;
BEGIN
  IF p_order IS NULL OR coalesce(cardinality(p_variants), 0) = 0
     OR cardinality(p_variants) <> coalesce(cardinality(p_quantities), 0)
     OR EXISTS (SELECT 1 FROM unnest(p_quantities) AS q WHERE q IS NULL OR q < 1) THEN
    RAISE EXCEPTION 'catalog.stock_invalid: an order names its variants and a positive quantity for each' USING ERRCODE = 'check_violation';
  END IF;
  IF the_location IS NULL THEN
    SELECT l.id INTO the_location FROM public.locations l WHERE l.store_id = the_store AND l.is_default;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.locations l WHERE l.store_id = the_store AND l.id = the_location) THEN
    RAISE EXCEPTION 'catalog.location_not_found: %', the_location USING ERRCODE = 'no_data_found';
  END IF;

  FOR line IN
    SELECT t.vid, sum(t.qty)::integer AS qty
      FROM unnest(p_variants, p_quantities) AS t (vid, qty)
     GROUP BY t.vid
     ORDER BY t.vid
  LOOP
    PERFORM 1 FROM public.catalog_variants v WHERE v.store_id = the_store AND v.id = line.vid FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog.variant_not_found: %', line.vid USING ERRCODE = 'no_data_found';
    END IF;
    -- No level anywhere: the variant is not tracked and has no limit.
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.inventory_levels il WHERE il.store_id = the_store AND il.variant_id = line.vid);

    UPDATE public.inventory_levels il
       SET available = il.available - line.qty, version = il.version + 1, updated_at = p_at
     WHERE il.store_id = the_store AND il.variant_id = line.vid AND il.location_id = the_location
       AND il.available >= line.qty
    RETURNING il.id, il.version, il.available, il.low_threshold INTO lvl;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog.out_of_stock: %', line.vid USING ERRCODE = 'check_violation';
    END IF;

    INSERT INTO public.inventory_movements
      (store_id, variant_id, location_id, delta, available_after, reason, order_id, actor_kind, actor_id, created_at)
    VALUES (the_store, line.vid, the_location, -line.qty, lvl.available, 'reserve', p_order, p_actor_kind, p_actor_id, p_at);

    out_variant := line.vid;
    out_location := the_location;
    out_level := lvl.id;
    out_version := lvl.version;
    out_available := lvl.available;
    out_threshold := lvl.low_threshold;
    out_quantity := line.qty;
    RETURN NEXT;
  END LOOP;
END
$$;

-- Gives back everything an order took, to the place it took it, once. A second
-- call (or a second order of events: rejected, then expired) finds the return
-- already logged and changes nothing.
CREATE FUNCTION stock_release(p_order uuid, p_actor_kind text, p_actor_id text, p_at timestamptz)
RETURNS TABLE (out_variant uuid, out_location uuid, out_available integer, out_quantity integer)
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  the_store uuid := public.stock_store();
  taken record;
  current_level integer;
  inserted integer;
BEGIN
  FOR taken IN
    SELECT m.variant_id AS vid, m.location_id AS lid, -m.delta AS qty
      FROM public.inventory_movements m
     WHERE m.store_id = the_store AND m.order_id = p_order AND m.reason = 'reserve'
     ORDER BY m.variant_id
  LOOP
    PERFORM 1 FROM public.catalog_variants v WHERE v.store_id = the_store AND v.id = taken.vid FOR NO KEY UPDATE;
    CONTINUE WHEN NOT FOUND;
    SELECT il.available INTO current_level FROM public.inventory_levels il
     WHERE il.store_id = the_store AND il.variant_id = taken.vid AND il.location_id = taken.lid;
    -- The variant stopped being tracked since: nothing to give back to.
    CONTINUE WHEN NOT FOUND;

    INSERT INTO public.inventory_movements
      (store_id, variant_id, location_id, delta, available_after, reason, order_id, actor_kind, actor_id, created_at)
    VALUES (the_store, taken.vid, taken.lid, taken.qty, current_level + taken.qty, 'release', p_order, p_actor_kind, p_actor_id, p_at)
    ON CONFLICT (store_id, order_id, variant_id, reason) WHERE order_id IS NOT NULL DO NOTHING;
    GET DIAGNOSTICS inserted = ROW_COUNT;
    CONTINUE WHEN inserted = 0;

    UPDATE public.inventory_levels il
       SET available = il.available + taken.qty, version = il.version + 1, updated_at = p_at
     WHERE il.store_id = the_store AND il.variant_id = taken.vid AND il.location_id = taken.lid;

    out_variant := taken.vid;
    out_location := taken.lid;
    out_available := current_level + taken.qty;
    out_quantity := taken.qty;
    RETURN NEXT;
  END LOOP;
END
$$;

-- Sets the count of one variant at one location, and the alert threshold when
-- one is given (NULL keeps it). The first count makes the variant tracked.
CREATE FUNCTION stock_set(
  p_variant uuid, p_location uuid, p_available integer, p_threshold integer,
  p_actor_kind text, p_actor_id text, p_at timestamptz
) RETURNS TABLE (
  out_level uuid, out_location uuid, out_version integer, out_before integer, out_available integer, out_threshold integer
)
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  the_store uuid := public.stock_store();
  the_location uuid := p_location;
  before_level integer;
  lvl record;
BEGIN
  IF p_available IS NULL OR p_available < 0 OR p_available > 1000000000 OR p_threshold < 0 OR p_threshold > 1000000000 THEN
    RAISE EXCEPTION 'catalog.stock_invalid: a stock count is a whole number of zero or more' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM public.catalog_variants v WHERE v.store_id = the_store AND v.id = p_variant FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'catalog.variant_not_found: %', p_variant USING ERRCODE = 'no_data_found';
  END IF;
  IF the_location IS NULL THEN
    SELECT l.id INTO the_location FROM public.locations l WHERE l.store_id = the_store AND l.is_default;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.locations l WHERE l.store_id = the_store AND l.id = the_location) THEN
    RAISE EXCEPTION 'catalog.location_not_found: %', the_location USING ERRCODE = 'no_data_found';
  END IF;

  SELECT il.available INTO before_level FROM public.inventory_levels il
   WHERE il.store_id = the_store AND il.variant_id = p_variant AND il.location_id = the_location;
  IF FOUND THEN
    UPDATE public.inventory_levels il
       SET available = p_available, low_threshold = coalesce(p_threshold, il.low_threshold),
           version = il.version + 1, updated_at = p_at
     WHERE il.store_id = the_store AND il.variant_id = p_variant AND il.location_id = the_location
    RETURNING il.id, il.version, il.available, il.low_threshold INTO lvl;
  ELSE
    INSERT INTO public.inventory_levels (store_id, variant_id, location_id, available, low_threshold, updated_at)
      VALUES (the_store, p_variant, the_location, p_available, coalesce(p_threshold, 0), p_at)
    RETURNING id, version, available, low_threshold INTO lvl;
  END IF;

  INSERT INTO public.inventory_movements
    (store_id, variant_id, location_id, delta, available_after, reason, actor_kind, actor_id, created_at)
  VALUES (the_store, p_variant, the_location, p_available - coalesce(before_level, 0), p_available, 'set', p_actor_kind, p_actor_id, p_at);

  out_level := lvl.id;
  out_location := the_location;
  out_version := lvl.version;
  out_before := before_level;
  out_available := lvl.available;
  out_threshold := lvl.low_threshold;
  RETURN NEXT;
END
$$;

-- Stops tracking a variant: its levels go, and it has no limit again.
CREATE FUNCTION stock_untrack(p_variant uuid, p_actor_kind text, p_actor_id text, p_at timestamptz)
RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  the_store uuid := public.stock_store();
  dropped record;
  removed integer := 0;
BEGIN
  PERFORM 1 FROM public.catalog_variants v WHERE v.store_id = the_store AND v.id = p_variant FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'catalog.variant_not_found: %', p_variant USING ERRCODE = 'no_data_found';
  END IF;
  FOR dropped IN
    SELECT il.location_id AS lid, il.available AS qty
      FROM public.inventory_levels il
     WHERE il.store_id = the_store AND il.variant_id = p_variant
     ORDER BY il.location_id
  LOOP
    INSERT INTO public.inventory_movements
      (store_id, variant_id, location_id, delta, available_after, reason, actor_kind, actor_id, created_at)
    VALUES (the_store, p_variant, dropped.lid, -dropped.qty, 0, 'untrack', p_actor_kind, p_actor_id, p_at);
    removed := removed + 1;
  END LOOP;
  DELETE FROM public.inventory_levels il WHERE il.store_id = the_store AND il.variant_id = p_variant;
  RETURN removed;
END
$$;

GRANT EXECUTE ON FUNCTION
  stock_store(),
  stock_reserve(uuid, uuid, uuid[], integer[], text, text, timestamptz),
  stock_release(uuid, text, text, timestamptz),
  stock_set(uuid, uuid, integer, integer, text, text, timestamptz),
  stock_untrack(uuid, text, text, timestamptz)
TO arabfy_app;
