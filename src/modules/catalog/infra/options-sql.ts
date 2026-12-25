// The option statements of the catalog on Postgres (spec 18.2): the options of a product and the id of each of
// their values, and what happens to a variant or a value an order has named. A value row is the value's identity;
// the name arrays on the option and on the variants stay filled from it, because the storefront reads them.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { CatalogTransaction } from '../application/ports.ts';

type OptionMethods = Pick<CatalogTransaction, 'replaceOptions' | 'retireVariants' | 'productHasOrders'>;

export function optionMethods(tx: Tx, storeId: string): OptionMethods {
  return {
    async replaceOptions(productId, options, at) {
      await sql`DELETE FROM catalog_product_options WHERE store_id = ${storeId} AND product_id = ${productId}`.execute(tx);
      const values = options.flatMap((option, optionPosition) => option.valuesEn.map((en, position) => ({
        id: option.valueIds[position] ?? '',
        optionPosition,
        position,
        ar: option.valuesAr[position] ?? '',
        en,
      })));
      for (const [position, option] of options.entries()) {
        await sql`
          INSERT INTO catalog_product_options (store_id, product_id, position, name_ar, name_en, values_ar, values_en)
          VALUES (${storeId}, ${productId}, ${position}, ${option.nameAr}, ${option.nameEn}, ${[...option.valuesAr]}::text[], ${[...option.valuesEn]}::text[])`.execute(tx);
      }
      await sql`
        UPDATE catalog_products SET option_names_ar = ${options.map((o) => o.nameAr)}::text[], option_names_en = ${options.map((o) => o.nameEn)}::text[]
        WHERE store_id = ${storeId} AND id = ${productId}`.execute(tx);

      // A value that is gone is archived when a sold variant names it, so the name still reads; otherwise it is deleted.
      const kept = values.map((v) => v.id);
      await sql`
        WITH gone AS (
          SELECT ov.id,
                 EXISTS (SELECT 1 FROM catalog_variants v JOIN order_lines ol ON ol.store_id = v.store_id AND ol.variant_id = v.id
                          WHERE v.store_id = ov.store_id AND v.product_id = ov.product_id AND v.option_value_ids @> ARRAY[ov.id]) AS sold
            FROM catalog_option_values ov
           WHERE ov.store_id = ${storeId} AND ov.product_id = ${productId} AND ov.archived_at IS NULL AND NOT (ov.id = ANY(${kept}::uuid[]))
        ), archived AS (
          UPDATE catalog_option_values ov SET archived_at = ${at}::timestamptz FROM gone
           WHERE ov.store_id = ${storeId} AND ov.id = gone.id AND gone.sold
        )
        DELETE FROM catalog_option_values ov USING gone WHERE ov.store_id = ${storeId} AND ov.id = gone.id AND NOT gone.sold`.execute(tx);
      if (values.length > 0) {
        await sql`
          INSERT INTO catalog_option_values (store_id, id, product_id, option_position, position, value_ar, value_en)
          SELECT ${storeId}, t.id, ${productId}, t.option_position, t.position, t.value_ar, t.value_en
            FROM unnest(${kept}::uuid[], ${values.map((v) => v.optionPosition)}::smallint[], ${values.map((v) => v.position)}::smallint[],
                        ${values.map((v) => v.ar)}::text[], ${values.map((v) => v.en)}::text[]) AS t (id, option_position, position, value_ar, value_en)
          ON CONFLICT (store_id, id) DO UPDATE
            SET option_position = EXCLUDED.option_position, position = EXCLUDED.position,
                value_ar = EXCLUDED.value_ar, value_en = EXCLUDED.value_en, archived_at = NULL`.execute(tx);
      }
      await renameVariants(tx, storeId, productId);
    },

    async retireVariants(variantIds, at) {
      if (variantIds.length === 0) return;
      await sql`
        WITH sold AS (
          SELECT DISTINCT variant_id FROM order_lines WHERE store_id = ${storeId} AND variant_id = ANY(${[...variantIds]}::uuid[])
        ), archived AS (
          UPDATE catalog_variants v SET archived_at = ${at}::timestamptz FROM sold WHERE v.store_id = ${storeId} AND v.id = sold.variant_id
        )
        DELETE FROM catalog_variants v
         WHERE v.store_id = ${storeId} AND v.id = ANY(${[...variantIds]}::uuid[]) AND NOT EXISTS (SELECT 1 FROM sold WHERE sold.variant_id = v.id)`.execute(tx);
    },

    async productHasOrders(productId) {
      const r = await sql`SELECT 1 FROM order_lines WHERE store_id = ${storeId} AND product_id = ${productId}::uuid LIMIT 1`.execute(tx);
      return r.rows.length > 0;
    },
  };
}

/**
 * Brings the names on the variants of a product up to the values they are made of, so a renamed value reads
 * renamed in the store. A title the merchant wrote by hand is left alone; one that was only the names joined follows them.
 * A variant whose values are no longer all there is left as it was, until its variants are generated again.
 */
async function renameVariants(tx: Tx, storeId: string, productId: string): Promise<void> {
  await sql`
    UPDATE catalog_variants v
       SET option_values_ar = n.ar, option_values_en = n.en,
           title_ar = CASE WHEN v.title_ar = array_to_string(v.option_values_ar, ' / ') THEN array_to_string(n.ar, ' / ') ELSE v.title_ar END,
           title_en = CASE WHEN v.title_en = array_to_string(v.option_values_en, ' / ') THEN array_to_string(n.en, ' / ') ELSE v.title_en END
      FROM (
        SELECT x.id,
               array_agg(ov.value_ar ORDER BY u.ord) AS ar,
               array_agg(ov.value_en ORDER BY u.ord) AS en,
               count(*) AS found, max(cardinality(x.option_value_ids)) AS wanted
          FROM catalog_variants x
          CROSS JOIN LATERAL unnest(x.option_value_ids) WITH ORDINALITY AS u (value_id, ord)
          JOIN catalog_option_values ov ON ov.store_id = x.store_id AND ov.id = u.value_id
         WHERE x.store_id = ${storeId} AND x.product_id = ${productId}::uuid AND x.archived_at IS NULL
         GROUP BY x.id
      ) n
     WHERE v.store_id = ${storeId} AND v.id = n.id AND n.found = n.wanted
       AND (v.option_values_ar IS DISTINCT FROM n.ar OR v.option_values_en IS DISTINCT FROM n.en)`.execute(tx);
}
