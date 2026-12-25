-- Spec 18.3 (m19): money that reaches us after a hold's time ran out may still make its order if the
-- stock is there. The hold gave its stock back when it expired (reason 'release'), and a movement is
-- keyed by (order, variant, reason), so taking the stock a second time needs its own reasons:
-- 'reserve_late' and, when that order is later cancelled, 'release_late'.
--
-- stock_reserve_late takes all of the stock or none of it and ANSWERS whether it did (no error, so the
-- caller's transaction stays usable to refund the shopper). stock_release gives back what an order took
-- by either reserve, each once.
ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_reason_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_reason_check
  CHECK (reason IN ('set', 'reserve', 'release', 'untrack', 'adjust', 'restock', 'reserve_late', 'release_late'));
ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_order_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_order_check
  CHECK (order_id IS NOT NULL OR reason NOT IN ('reserve', 'release', 'reserve_late', 'release_late'));

CREATE FUNCTION stock_reserve_late(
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
  FOR line IN
    SELECT t.vid, sum(t.qty)::integer AS qty FROM unnest(p_variants, p_quantities) AS t (vid, qty) GROUP BY t.vid ORDER BY t.vid
  LOOP
    PERFORM 1 FROM public.catalog_variants v WHERE v.store_id = the_store AND v.id = line.vid FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.inventory_levels il WHERE il.store_id = the_store AND il.variant_id = line.vid);
    IF NOT EXISTS (SELECT 1 FROM public.inventory_levels il
                    WHERE il.store_id = the_store AND il.variant_id = line.vid AND il.location_id = the_location AND il.available >= line.qty) THEN
      RETURN false;
    END IF;
  END LOOP;

  FOR line IN
    SELECT t.vid, sum(t.qty)::integer AS qty FROM unnest(p_variants, p_quantities) AS t (vid, qty) GROUP BY t.vid ORDER BY t.vid
  LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.inventory_levels il WHERE il.store_id = the_store AND il.variant_id = line.vid);
    UPDATE public.inventory_levels il
       SET available = il.available - line.qty, version = il.version + 1, updated_at = p_at
     WHERE il.store_id = the_store AND il.variant_id = line.vid AND il.location_id = the_location
    RETURNING il.available INTO lvl;
    INSERT INTO public.inventory_movements
      (store_id, variant_id, location_id, delta, available_after, reason, order_id, actor_kind, actor_id, created_at)
    VALUES (the_store, line.vid, the_location, -line.qty, lvl.available, 'reserve_late', p_order, p_actor_kind, p_actor_id, p_at);
  END LOOP;
  RETURN true;
END
$$;

-- Gives back everything an order took, to the place it took it, once for each way of taking it, less what refunds
-- already put back (0066). What refunds put back came out of the order's live reservation: the late one when there is
-- one, since the first was given back when its hold ran out.
CREATE OR REPLACE FUNCTION stock_release(p_order uuid, p_actor_kind text, p_actor_id text, p_at timestamptz)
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
    SELECT m.variant_id AS vid, m.location_id AS lid,
           -m.delta - CASE WHEN m.reason = 'reserve_late' OR NOT EXISTS (
                        SELECT 1 FROM public.inventory_movements l
                         WHERE l.store_id = m.store_id AND l.order_id = p_order AND l.variant_id = m.variant_id AND l.reason = 'reserve_late')
                      THEN coalesce((SELECT sum(r.delta) FROM public.inventory_movements r
                                       JOIN public.order_refunds f ON f.store_id = r.store_id AND f.id = r.refund_id
                                      WHERE r.store_id = m.store_id AND r.reason = 'restock' AND f.order_id = p_order AND r.variant_id = m.variant_id), 0)
                      ELSE 0 END::integer AS qty,
           CASE m.reason WHEN 'reserve' THEN 'release' ELSE 'release_late' END AS gives
      FROM public.inventory_movements m
     WHERE m.store_id = the_store AND m.order_id = p_order AND m.reason IN ('reserve', 'reserve_late')
     ORDER BY m.variant_id, m.reason
  LOOP
    PERFORM 1 FROM public.catalog_variants v WHERE v.store_id = the_store AND v.id = taken.vid FOR NO KEY UPDATE;
    CONTINUE WHEN NOT FOUND;
    SELECT il.available INTO current_level FROM public.inventory_levels il
     WHERE il.store_id = the_store AND il.variant_id = taken.vid AND il.location_id = taken.lid;
    -- The variant stopped being tracked since: nothing to give back to.
    CONTINUE WHEN NOT FOUND;

    -- All of it may already be back, by refunds: the row is still written, with a zero change, so a second call finds it.
    INSERT INTO public.inventory_movements
      (store_id, variant_id, location_id, delta, available_after, reason, order_id, actor_kind, actor_id, created_at)
    VALUES (the_store, taken.vid, taken.lid, taken.qty, current_level + taken.qty, taken.gives, p_order, p_actor_kind, p_actor_id, p_at)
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

GRANT EXECUTE ON FUNCTION stock_reserve_late(uuid, uuid[], integer[], text, text, timestamptz) TO arabfy_app;
