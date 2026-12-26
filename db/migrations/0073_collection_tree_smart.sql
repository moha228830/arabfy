-- m22 catalog (spec 18.5, CAT-22, CAT-23): nested collections and smart collections. Runs as arabfy_migrator.
--
-- A collection may have a parent. A trigger refuses a collection that would become its own ancestor and a tree deeper than
-- three levels (the collection counts as the first). Moves take one lock per store, so two moves that would only form a
-- cycle TOGETHER cannot both pass.
--
-- A smart collection has conditions: { "match": "all" | "any", "rules": [ ... ] } with a rule of
--   { "field": "tag", "value": "sale" }                       the product has this tag
--   { "field": "brand", "value": "Acme" }                     the brand is this (any case)
--   { "field": "price", "op": "gte" | "lte", "value": "1000" } the lowest price of a variant that can be bought, in minor units
--   { "field": "in_stock", "value": true | false }            a variant can be bought now (pre-order counts)
--   { "field": "custom", "def": "<uuid>", "op": "eq" | "gte" | "lte", "value": ... }  a custom field of the product
-- Its products are rows of catalog_collection_products like any collection's, written by the triggers below whenever a
-- product, a variant, a stock level or a custom value changes; a merchant cannot add to it by hand (the use case refuses).
ALTER TABLE catalog_collections
  ADD COLUMN parent_id uuid,
  ADD COLUMN kind text NOT NULL DEFAULT 'manual',
  ADD COLUMN conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT catalog_collections_parent_fkey FOREIGN KEY (store_id, parent_id)
    REFERENCES catalog_collections (store_id, id) ON DELETE SET NULL (parent_id),
  ADD CONSTRAINT catalog_collections_kind_check CHECK (kind IN ('manual', 'smart')),
  ADD CONSTRAINT catalog_collections_parent_self_check CHECK (parent_id IS NULL OR parent_id <> id),
  ADD CONSTRAINT catalog_collections_conditions_check CHECK (
    jsonb_typeof(conditions) = 'object'
    AND ((kind = 'smart') = (conditions ? 'rules'))
    AND (kind <> 'smart' OR (jsonb_typeof(conditions -> 'rules') = 'array' AND jsonb_array_length(conditions -> 'rules') BETWEEN 1 AND 10
                             AND conditions ->> 'match' IN ('all', 'any')))
  );
CREATE INDEX catalog_collections_parent_idx ON catalog_collections (store_id, parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX catalog_collections_smart_idx ON catalog_collections (store_id) WHERE kind = 'smart';

CREATE FUNCTION catalog_collections_tree() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  cursor_id uuid;
  above integer := 0;
  below integer := 0;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('catalog_collection_tree:' || NEW.store_id::text, 0));
  IF NEW.parent_id = NEW.id THEN
    RAISE EXCEPTION 'catalog.collection_cycle: a collection cannot be its own parent' USING ERRCODE = 'check_violation';
  END IF;
  cursor_id := NEW.parent_id;
  WHILE cursor_id IS NOT NULL LOOP
    above := above + 1;
    IF cursor_id = NEW.id OR above > 10 THEN
      RAISE EXCEPTION 'catalog.collection_cycle: a collection cannot be its own ancestor' USING ERRCODE = 'check_violation';
    END IF;
    SELECT c.parent_id INTO cursor_id FROM public.catalog_collections c WHERE c.store_id = NEW.store_id AND c.id = cursor_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'catalog.collection_parent_unknown: %', NEW.parent_id USING ERRCODE = 'foreign_key_violation';
    END IF;
  END LOOP;
  IF TG_OP = 'UPDATE' THEN
    WITH RECURSIVE sub (id, depth) AS (
      SELECT c.id, 1 FROM public.catalog_collections c WHERE c.store_id = NEW.store_id AND c.parent_id = NEW.id
      UNION ALL
      SELECT c.id, s.depth + 1 FROM public.catalog_collections c JOIN sub s ON c.parent_id = s.id WHERE c.store_id = NEW.store_id AND s.depth < 10
    )
    SELECT coalesce(max(depth), 0) INTO below FROM sub;
  END IF;
  -- `above` is the number of ancestors: this collection sits at level above + 1, and its deepest child at above + 1 + below.
  IF above + 1 + below > 3 THEN
    RAISE EXCEPTION 'catalog.collection_too_deep: a collection tree has at most three levels' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER catalog_collections_tree BEFORE INSERT OR UPDATE OF parent_id ON catalog_collections
  FOR EACH ROW EXECUTE FUNCTION catalog_collections_tree();

-- Does this product satisfy the conditions? A product with no rule that holds is not in a smart collection of "any".
CREATE FUNCTION catalog_smart_matches(p_store uuid, p_product uuid, p_conditions jsonb) RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  rule jsonb;
  holds boolean;
  all_of boolean := coalesce(p_conditions ->> 'match', 'all') = 'all';
  seen integer := 0;
  lowest bigint;
  prod record;
  val record;
  op text;
BEGIN
  SELECT p.tags, p.brand, p.preorder INTO prod FROM public.catalog_products p WHERE p.store_id = p_store AND p.id = p_product;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  FOR rule IN SELECT jsonb_array_elements(p_conditions -> 'rules') LOOP
    seen := seen + 1;
    op := coalesce(rule ->> 'op', 'eq');
    holds := false;
    CASE rule ->> 'field'
      WHEN 'tag' THEN
        holds := lower(rule ->> 'value') = ANY (SELECT lower(t) FROM unnest(prod.tags) AS t);
      WHEN 'brand' THEN
        holds := prod.brand <> '' AND lower(prod.brand) = lower(rule ->> 'value');
      WHEN 'price' THEN
        SELECT min(v.price_amount) INTO lowest FROM public.catalog_variants v
         WHERE v.store_id = p_store AND v.product_id = p_product AND v.archived_at IS NULL AND NOT v.disabled;
        IF lowest IS NOT NULL AND (rule ->> 'value') ~ '^[0-9]{1,15}$' THEN
          holds := CASE op WHEN 'gte' THEN lowest >= (rule ->> 'value')::bigint WHEN 'lte' THEN lowest <= (rule ->> 'value')::bigint ELSE lowest = (rule ->> 'value')::bigint END;
        END IF;
      WHEN 'in_stock' THEN
        holds := coalesce((
          SELECT bool_or(v.available IS NULL OR v.available > 0 OR prod.preorder) FROM public.catalog_variants v
           WHERE v.store_id = p_store AND v.product_id = p_product AND v.archived_at IS NULL AND NOT v.disabled), false)
          = (coalesce(rule ->> 'value', 'true') = 'true');
      WHEN 'custom' THEN
        IF (rule ->> 'def') ~ '^[0-9a-f-]{36}$' THEN
          SELECT f.type, f.value_text, f.value_number, f.value_bool, f.value_date INTO val
            FROM public.catalog_product_field_values f
           WHERE f.store_id = p_store AND f.product_id = p_product AND f.def_id = (rule ->> 'def')::uuid;
          IF FOUND THEN
            IF val.type IN ('text', 'choice') THEN
              holds := lower(val.value_text) = lower(coalesce(rule ->> 'value', ''));
            ELSIF val.type = 'boolean' THEN
              holds := val.value_bool = (coalesce(rule ->> 'value', '') = 'true');
            ELSIF val.type = 'number' AND (rule ->> 'value') ~ '^-?[0-9]{1,24}(\.[0-9]{1,6})?$' THEN
              holds := CASE op WHEN 'gte' THEN val.value_number >= (rule ->> 'value')::numeric WHEN 'lte' THEN val.value_number <= (rule ->> 'value')::numeric ELSE val.value_number = (rule ->> 'value')::numeric END;
            ELSIF val.type = 'date' AND (rule ->> 'value') ~ '^\d{4}-\d{2}-\d{2}$' THEN
              holds := CASE op WHEN 'gte' THEN val.value_date >= (rule ->> 'value')::date WHEN 'lte' THEN val.value_date <= (rule ->> 'value')::date ELSE val.value_date = (rule ->> 'value')::date END;
            END IF;
          END IF;
        END IF;
      ELSE
        holds := false;
    END CASE;
    IF all_of AND NOT holds THEN
      RETURN false;
    ELSIF NOT all_of AND holds THEN
      RETURN true;
    END IF;
  END LOOP;
  RETURN all_of AND seen > 0;
END
$$;

-- Puts one product right in every smart collection of its store.
CREATE FUNCTION catalog_smart_sync_product(p_store uuid, p_product uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  c record;
  inside boolean;
BEGIN
  FOR c IN SELECT s.id, s.conditions FROM public.catalog_collections s WHERE s.store_id = p_store AND s.kind = 'smart' ORDER BY s.id LOOP
    inside := public.catalog_smart_matches(p_store, p_product, c.conditions);
    IF inside THEN
      INSERT INTO public.catalog_collection_products (store_id, collection_id, product_id, position)
      SELECT p_store, c.id, p_product, coalesce((SELECT max(x.position) + 1 FROM public.catalog_collection_products x WHERE x.store_id = p_store AND x.collection_id = c.id), 0)
      ON CONFLICT DO NOTHING;
    ELSE
      DELETE FROM public.catalog_collection_products x WHERE x.store_id = p_store AND x.collection_id = c.id AND x.product_id = p_product;
    END IF;
  END LOOP;
END
$$;

-- Rebuilds one smart collection from its conditions (when they change, or when it is made).
CREATE FUNCTION catalog_smart_sync_collection(p_store uuid, p_collection uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  cond jsonb;
BEGIN
  SELECT c.conditions INTO cond FROM public.catalog_collections c WHERE c.store_id = p_store AND c.id = p_collection AND c.kind = 'smart';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  DELETE FROM public.catalog_collection_products x
   WHERE x.store_id = p_store AND x.collection_id = p_collection
     AND NOT public.catalog_smart_matches(p_store, x.product_id, cond);
  INSERT INTO public.catalog_collection_products (store_id, collection_id, product_id, position)
  SELECT p_store, p_collection, p.id, row_number() OVER (ORDER BY p.created_at, p.id) - 1
    FROM public.catalog_products p
   WHERE p.store_id = p_store AND public.catalog_smart_matches(p_store, p.id, cond)
  ON CONFLICT DO NOTHING;
END
$$;

CREATE FUNCTION catalog_smart_after_collection() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.catalog_smart_sync_collection(NEW.store_id, NEW.id);
  RETURN NULL;
END
$$;

CREATE TRIGGER catalog_smart_after_collection AFTER INSERT OR UPDATE OF kind, conditions ON catalog_collections
  FOR EACH ROW WHEN (NEW.kind = 'smart') EXECUTE FUNCTION catalog_smart_after_collection();

-- A change to what a rule reads puts the product right. The look for a smart collection comes first and is one index probe,
-- so a store that has none pays nothing on a sale (the stock sync fires this on every sale).
CREATE FUNCTION catalog_smart_after_product() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  changed jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  the_store uuid := (changed ->> 'store_id')::uuid;
  -- The column that names the product: 'id' on a product, 'product_id' on a variant and on a custom value.
  the_product uuid := (changed ->> TG_ARGV[0])::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.catalog_collections c WHERE c.store_id = the_store AND c.kind = 'smart')
     AND EXISTS (SELECT 1 FROM public.catalog_products p WHERE p.store_id = the_store AND p.id = the_product) THEN
    PERFORM public.catalog_smart_sync_product(the_store, the_product);
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER catalog_smart_after_product AFTER INSERT OR UPDATE OF tags, brand, preorder ON catalog_products
  FOR EACH ROW EXECUTE FUNCTION catalog_smart_after_product('id');
CREATE TRIGGER catalog_smart_after_variant AFTER INSERT OR DELETE OR UPDATE OF price_amount, available, disabled, archived_at ON catalog_variants
  FOR EACH ROW EXECUTE FUNCTION catalog_smart_after_product('product_id');
CREATE TRIGGER catalog_smart_after_value AFTER INSERT OR DELETE OR UPDATE ON catalog_product_field_values
  FOR EACH ROW EXECUTE FUNCTION catalog_smart_after_product('product_id');

-- The triggers above run as the writer of the row and call these: without the right to execute them a writer could not save a
-- collection or a product of a store that has a smart collection (the default grant of a function to everybody is revoked here).
GRANT EXECUTE ON FUNCTION catalog_smart_matches(uuid, uuid, jsonb), catalog_smart_sync_product(uuid, uuid), catalog_smart_sync_collection(uuid, uuid) TO arabfy_app, arabfy_platform;
