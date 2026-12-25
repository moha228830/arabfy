-- m18 catalog (CAT-8): the products a store already has move onto option value ids with nothing lost. Every value of
-- every option gets a row, and every variant is given the ids of its values, found by option place and by the names
-- it carries today. Runs as arabfy_migrator. Safe to run again: it only touches a product that has no value rows yet
-- and a variant that has no ids yet, so it also finishes a store a still-running older version wrote to meanwhile.
INSERT INTO catalog_option_values (store_id, id, product_id, option_position, position, value_ar, value_en)
SELECT o.store_id, gen_random_uuid(), o.product_id, o.position, t.n - 1, t.value_ar, t.value_en
FROM catalog_product_options o
CROSS JOIN LATERAL unnest(o.values_ar, o.values_en) WITH ORDINALITY AS t (value_ar, value_en, n)
WHERE NOT EXISTS (
  SELECT 1 FROM catalog_option_values ov
  WHERE ov.store_id = o.store_id AND ov.product_id = o.product_id AND ov.option_position = o.position
);

-- A variant whose names no longer match its product's values keeps no ids: it is replaced the next time its
-- variants are generated, as it would have been when it was known by its names.
WITH found AS (
  SELECT v.store_id, v.id, array_agg(ov.id ORDER BY g.i) AS ids
  FROM catalog_variants v
  CROSS JOIN LATERAL generate_subscripts(v.option_values_en, 1) AS g (i)
  JOIN catalog_option_values ov
    ON ov.store_id = v.store_id AND ov.product_id = v.product_id AND ov.option_position = g.i - 1
   AND ov.value_en = v.option_values_en[g.i] AND ov.value_ar = v.option_values_ar[g.i] AND ov.archived_at IS NULL
  WHERE cardinality(v.option_value_ids) = 0 AND cardinality(v.option_values_en) > 0
  GROUP BY v.store_id, v.id
)
UPDATE catalog_variants v SET option_value_ids = found.ids
FROM found
WHERE v.store_id = found.store_id AND v.id = found.id AND cardinality(found.ids) = cardinality(v.option_values_en);
