-- PAY-4 (spec 18.3): a partial refund may put the quantity it refunds back on the shelf, per line.
-- `stock_restock` follows the stock functions of 0011: it runs as the caller, takes the variant row first, and adds a row
-- to the movements log. The movement is `restock`, carries the refund that caused it, and has no order id: the log's
-- unique key (one reserve and one release per order and variant) is for the order as a whole, and an order may be
-- partly restocked many times.
-- `stock_release` (the cancel, the return, the reject) gives back what the order took LESS what refunds already restocked,
-- so a cancel after a partial refund does not put the same units back twice. Runs as arabfy_migrator.

ALTER TABLE inventory_movements ADD COLUMN refund_id uuid;
ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_reason_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_reason_check
  CHECK (reason IN ('set', 'reserve', 'release', 'untrack', 'adjust', 'restock'));
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_restock_check
  CHECK (num_nonnulls(refund_id) = (reason = 'restock')::integer);

-- Puts `p_quantity` of the order's variant back where the order took it. Nothing happens for a variant that is no longer tracked.
CREATE FUNCTION stock_restock(p_order uuid, p_variant uuid, p_quantity integer, p_refund uuid, p_actor_kind text, p_actor_id text, p_at timestamptz)
RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  the_store uuid := public.stock_store();
  taken record;
  current_level integer;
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
  INSERT INTO public.inventory_movements (store_id, variant_id, location_id, delta, available_after, reason, order_id, refund_id, actor_kind, actor_id, created_at)
  VALUES (the_store, p_variant, taken.location_id, p_quantity, current_level + p_quantity, 'restock', NULL, p_refund, p_actor_kind, p_actor_id, p_at);
  UPDATE public.inventory_levels il
     SET available = il.available + p_quantity, version = il.version + 1, updated_at = p_at
   WHERE il.store_id = the_store AND il.variant_id = p_variant AND il.location_id = taken.location_id;
  RETURN current_level + p_quantity;
END
$$;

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
           -m.delta - coalesce((SELECT sum(r.delta) FROM public.inventory_movements r
                                  JOIN public.order_refunds f ON f.store_id = r.store_id AND f.id = r.refund_id
                                 WHERE r.store_id = m.store_id AND r.reason = 'restock' AND f.order_id = p_order AND r.variant_id = m.variant_id), 0)::integer AS qty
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

    -- All of it may already be back, by refunds: the release row is still written, with a zero change, so a second call finds it.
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

GRANT EXECUTE ON FUNCTION stock_restock(uuid, uuid, integer, uuid, text, text, timestamptz) TO arabfy_app;
