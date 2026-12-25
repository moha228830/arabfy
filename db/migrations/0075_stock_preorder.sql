-- m22 catalog (spec 18.5, CAT-20): pre-order. A product the merchant opened for pre-order is sold while its stock is
-- short or zero. The order takes what the shelf has (all of it, never below zero) and the rest is the pre-order; the
-- movement says only what really left the shelf, so giving it back (stock_release) and putting refunds back
-- (stock_restock) never put back more than was taken. A product that is not open for pre-order keeps the refusal
-- `catalog.out_of_stock`, whole, as before. Runs as arabfy_migrator.
--
-- stock_reserve and stock_reserve_late are 0011's and 0068's with the one branch added; stock_restock is 0066's with a
-- ceiling: it puts back at most what the order took and refunds have not already put back.
CREATE OR REPLACE FUNCTION stock_reserve(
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
  on_shelf integer;
  taken integer;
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

    taken := line.qty;
    UPDATE public.inventory_levels il
       SET available = il.available - line.qty, version = il.version + 1, updated_at = p_at
     WHERE il.store_id = the_store AND il.variant_id = line.vid AND il.location_id = the_location
       AND il.available >= line.qty
    RETURNING il.id, il.version, il.available, il.low_threshold INTO lvl;
    IF NOT FOUND THEN
      IF NOT EXISTS (SELECT 1 FROM public.catalog_variants v JOIN public.catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id
                      WHERE v.store_id = the_store AND v.id = line.vid AND p.preorder) THEN
        RAISE EXCEPTION 'catalog.out_of_stock: %', line.vid USING ERRCODE = 'check_violation';
      END IF;
      -- Open for pre-order: take what the shelf has; with an empty shelf the whole line is the pre-order and nothing moves.
      SELECT il.available INTO on_shelf FROM public.inventory_levels il
       WHERE il.store_id = the_store AND il.variant_id = line.vid AND il.location_id = the_location;
      CONTINUE WHEN NOT FOUND OR on_shelf = 0;
      taken := on_shelf;
      UPDATE public.inventory_levels il
         SET available = 0, version = il.version + 1, updated_at = p_at
       WHERE il.store_id = the_store AND il.variant_id = line.vid AND il.location_id = the_location
      RETURNING il.id, il.version, il.available, il.low_threshold INTO lvl;
    END IF;

    INSERT INTO public.inventory_movements
      (store_id, variant_id, location_id, delta, available_after, reason, order_id, actor_kind, actor_id, created_at)
    VALUES (the_store, line.vid, the_location, -taken, lvl.available, 'reserve', p_order, p_actor_kind, p_actor_id, p_at);

    out_variant := line.vid;
    out_location := the_location;
    out_level := lvl.id;
    out_version := lvl.version;
    out_available := lvl.available;
    out_threshold := lvl.low_threshold;
    out_quantity := taken;
    RETURN NEXT;
  END LOOP;
END
$$;

CREATE OR REPLACE FUNCTION stock_reserve_late(
  p_order uuid, p_variants uuid[], p_quantities integer[], p_actor_kind text, p_actor_id text, p_at timestamptz
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  the_store uuid := public.stock_store();
  the_location uuid;
  line record;
  lvl record;
  on_shelf integer;
  taken integer;
BEGIN
  IF p_order IS NULL OR coalesce(cardinality(p_variants), 0) = 0
     OR cardinality(p_variants) <> coalesce(cardinality(p_quantities), 0)
     OR EXISTS (SELECT 1 FROM unnest(p_quantities) AS q WHERE q IS NULL OR q < 1) THEN
    RAISE EXCEPTION 'catalog.stock_invalid: an order names its variants and a positive quantity for each' USING ERRCODE = 'check_violation';
  END IF;
  SELECT l.id INTO the_location FROM public.locations l WHERE l.store_id = the_store AND l.is_default;
  IF the_location IS NULL THEN
    RETURN false;
  END IF;

  -- Lock every variant in the order of its id (as stock_reserve does), then check them all before taking any.
  -- A variant open for pre-order passes the check whatever its shelf holds.
  FOR line IN
    SELECT t.vid, sum(t.qty)::integer AS qty FROM unnest(p_variants, p_quantities) AS t (vid, qty) GROUP BY t.vid ORDER BY t.vid
  LOOP
    PERFORM 1 FROM public.catalog_variants v WHERE v.store_id = the_store AND v.id = line.vid FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.inventory_levels il WHERE il.store_id = the_store AND il.variant_id = line.vid);
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.catalog_variants v JOIN public.catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id
                           WHERE v.store_id = the_store AND v.id = line.vid AND p.preorder);
    IF NOT EXISTS (SELECT 1 FROM public.inventory_levels il
                    WHERE il.store_id = the_store AND il.variant_id = line.vid AND il.location_id = the_location AND il.available >= line.qty) THEN
      RETURN false;
    END IF;
  END LOOP;

  FOR line IN
    SELECT t.vid, sum(t.qty)::integer AS qty FROM unnest(p_variants, p_quantities) AS t (vid, qty) GROUP BY t.vid ORDER BY t.vid
  LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.inventory_levels il WHERE il.store_id = the_store AND il.variant_id = line.vid);
    SELECT il.available INTO on_shelf FROM public.inventory_levels il
     WHERE il.store_id = the_store AND il.variant_id = line.vid AND il.location_id = the_location;
    CONTINUE WHEN NOT FOUND OR on_shelf = 0;
    taken := least(line.qty, on_shelf);
    UPDATE public.inventory_levels il
       SET available = il.available - taken, version = il.version + 1, updated_at = p_at
     WHERE il.store_id = the_store AND il.variant_id = line.vid AND il.location_id = the_location
    RETURNING il.available INTO lvl;
    INSERT INTO public.inventory_movements
      (store_id, variant_id, location_id, delta, available_after, reason, order_id, actor_kind, actor_id, created_at)
    VALUES (the_store, line.vid, the_location, -taken, lvl.available, 'reserve_late', p_order, p_actor_kind, p_actor_id, p_at);
  END LOOP;
  RETURN true;
END
$$;

CREATE OR REPLACE FUNCTION stock_restock(p_order uuid, p_variant uuid, p_quantity integer, p_refund uuid, p_actor_kind text, p_actor_id text, p_at timestamptz)
RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  the_store uuid := public.stock_store();
  taken record;
  current_level integer;
  room integer;
  put_back integer;
BEGIN
  IF p_quantity IS NULL OR p_quantity < 1 OR p_refund IS NULL THEN
    RAISE EXCEPTION 'catalog.stock_invalid: a restock names a positive quantity and its refund' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM public.catalog_variants v WHERE v.store_id = the_store AND v.id = p_variant FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- The order's live reservation: the late one (0068) when its first was given back at the hold's end.
  SELECT m.location_id, -m.delta AS qty INTO taken FROM public.inventory_movements m
   WHERE m.store_id = the_store AND m.order_id = p_order AND m.variant_id = p_variant AND m.reason IN ('reserve', 'reserve_late')
   ORDER BY (m.reason = 'reserve_late') DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT il.available INTO current_level FROM public.inventory_levels il
   WHERE il.store_id = the_store AND il.variant_id = p_variant AND il.location_id = taken.location_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- What refunds of this order already put back is not put back twice, and a pre-order line that took less than it
  -- asked for puts back no more than it took.
  room := taken.qty - coalesce((SELECT sum(r.delta) FROM public.inventory_movements r
                                  JOIN public.order_refunds f ON f.store_id = r.store_id AND f.id = r.refund_id
                                 WHERE r.store_id = the_store AND r.reason = 'restock' AND f.order_id = p_order AND r.variant_id = p_variant), 0)::integer;
  put_back := least(p_quantity, room);
  IF put_back < 1 THEN RETURN NULL; END IF;
  INSERT INTO public.inventory_movements (store_id, variant_id, location_id, delta, available_after, reason, order_id, refund_id, actor_kind, actor_id, created_at)
  VALUES (the_store, p_variant, taken.location_id, put_back, current_level + put_back, 'restock', NULL, p_refund, p_actor_kind, p_actor_id, p_at);
  UPDATE public.inventory_levels il
     SET available = il.available + put_back, version = il.version + 1, updated_at = p_at
   WHERE il.store_id = the_store AND il.variant_id = p_variant AND il.location_id = taken.location_id;
  RETURN current_level + put_back;
END
$$;
