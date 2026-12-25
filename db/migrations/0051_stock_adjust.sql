-- m18 catalog (CAT-10): stock changes by a difference and the version the panel saw. The panel used to send the number
-- it typed, so a sale that happened while the page was open was overwritten. `stock_adjust` locks the variant, refuses
-- a version that is no longer the level's, and adds the difference to what is there now. Runs as arabfy_migrator.
-- Widening the movements' reason check drops and adds a constraint: it removes no data and no column.
ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_reason_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_reason_check
  CHECK (reason IN ('set', 'reserve', 'release', 'untrack', 'adjust'));

CREATE FUNCTION stock_adjust(
  p_variant uuid, p_location uuid, p_delta integer, p_expected_version integer,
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
  current_level record;
  lvl record;
BEGIN
  IF p_delta IS NULL OR p_delta = 0 OR abs(p_delta) > 1000000000 OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'catalog.stock_invalid: a stock change is a whole number other than zero, against a version' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM public.catalog_variants v WHERE v.store_id = the_store AND v.id = p_variant FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'catalog.variant_not_found: %', p_variant USING ERRCODE = 'no_data_found';
  END IF;
  IF the_location IS NULL THEN
    SELECT l.id INTO the_location FROM public.locations l WHERE l.store_id = the_store AND l.is_default;
  END IF;
  SELECT il.version, il.available INTO current_level FROM public.inventory_levels il
   WHERE il.store_id = the_store AND il.variant_id = p_variant AND il.location_id = the_location;
  -- No level, or a newer one than the page saw: what the person looked at is not what is there.
  IF NOT FOUND OR current_level.version <> p_expected_version THEN
    RAISE EXCEPTION 'catalog.stock_stale: %', p_variant;
  END IF;
  IF current_level.available + p_delta < 0 THEN
    RAISE EXCEPTION 'catalog.stock_invalid: a count is never below zero' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.inventory_levels il
     SET available = il.available + p_delta, version = il.version + 1, updated_at = p_at
   WHERE il.store_id = the_store AND il.variant_id = p_variant AND il.location_id = the_location
  RETURNING il.id, il.version, il.available, il.low_threshold INTO lvl;

  INSERT INTO public.inventory_movements
    (store_id, variant_id, location_id, delta, available_after, reason, actor_kind, actor_id, created_at)
  VALUES (the_store, p_variant, the_location, p_delta, lvl.available, 'adjust', p_actor_kind, p_actor_id, p_at);

  out_level := lvl.id;
  out_location := the_location;
  out_version := lvl.version;
  out_before := current_level.available;
  out_available := lvl.available;
  out_threshold := lvl.low_threshold;
  RETURN NEXT;
END
$$;

GRANT EXECUTE ON FUNCTION stock_adjust(uuid, uuid, integer, integer, text, text, timestamptz) TO arabfy_app;
