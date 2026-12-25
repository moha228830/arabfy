// The product statements of the catalog on Postgres: products, options,
// variants, handles. Everything runs on the store's transaction, so row level
// security is on and the store id in each statement is the same one it checks.
import { sql, type RawBuilder } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { ProductView } from '../domain/model.ts';
import type { Cursor } from '../domain/cursor.ts';
import { isUuid } from '../domain/stock.ts';
import type { CatalogTransaction, HandleLookup, ProductFilter, ProductPatch, VariantPatch } from '../application/ports.ts';
import { toCurrency, toProduct, toSummary, type ImageRow, type OptionRow, type ProductRow, type SummaryRow, type VariantRow } from './rows.ts';

type ProductMethods = Pick<
  CatalogTransaction,
  | 'currency'
  | 'product'
  | 'products'
  | 'handleInUse'
  | 'handlesInUse'
  | 'skusInUse'
  | 'productCapacity'
  | 'jobProductIds'
  | 'jobCollectionIds'
  | 'lookupHandle'
  | 'insertProduct'
  | 'updateProduct'
  | 'insertVariants'
  | 'positionVariants'
  | 'updateVariant'
>;

const PRODUCT_COLUMNS = sql`id, handle, status, title_ar, title_en, description_ar, description_en,
  seo_title_ar, seo_title_en, seo_description_ar, seo_description_en, version, created_at, updated_at, created_by_job,
  brand, tags, publish_at, unpublish_at, preorder, to_char(preorder_expected_on, 'YYYY-MM-DD') AS preorder_expected_on,
  sold_by_weight, unit_ar, unit_en, quantity_step, min_quantity, max_quantity`;

function setClauses(patch: ProductPatch): RawBuilder<unknown>[] {
  const set: RawBuilder<unknown>[] = [];
  if (patch.handle !== undefined) set.push(sql`handle = ${patch.handle}`);
  if (patch.status !== undefined) set.push(sql`status = ${patch.status}`);
  if (patch.titleAr !== undefined) set.push(sql`title_ar = ${patch.titleAr}`);
  if (patch.titleEn !== undefined) set.push(sql`title_en = ${patch.titleEn}`);
  if (patch.descriptionAr !== undefined) set.push(sql`description_ar = ${patch.descriptionAr}`);
  if (patch.descriptionEn !== undefined) set.push(sql`description_en = ${patch.descriptionEn}`);
  if (patch.seoTitleAr !== undefined) set.push(sql`seo_title_ar = ${patch.seoTitleAr}`);
  if (patch.seoTitleEn !== undefined) set.push(sql`seo_title_en = ${patch.seoTitleEn}`);
  if (patch.seoDescriptionAr !== undefined) set.push(sql`seo_description_ar = ${patch.seoDescriptionAr}`);
  if (patch.seoDescriptionEn !== undefined) set.push(sql`seo_description_en = ${patch.seoDescriptionEn}`);
  if (patch.brand !== undefined) set.push(sql`brand = ${patch.brand}`);
  if (patch.tags !== undefined) set.push(sql`tags = ${[...patch.tags]}::text[]`);
  if (patch.publishAt !== undefined) set.push(sql`publish_at = ${patch.publishAt}::timestamptz`);
  if (patch.unpublishAt !== undefined) set.push(sql`unpublish_at = ${patch.unpublishAt}::timestamptz`);
  if (patch.preorder !== undefined) set.push(sql`preorder = ${patch.preorder}`);
  if (patch.preorderExpectedOn !== undefined) set.push(sql`preorder_expected_on = ${patch.preorderExpectedOn}::date`);
  if (patch.soldByWeight !== undefined) set.push(sql`sold_by_weight = ${patch.soldByWeight}`);
  if (patch.unitAr !== undefined) set.push(sql`unit_ar = ${patch.unitAr}`);
  if (patch.unitEn !== undefined) set.push(sql`unit_en = ${patch.unitEn}`);
  // The three rules of one line are checked together by the table, so they are written together.
  if (patch.quantityStep !== undefined || patch.minQuantity !== undefined || patch.maxQuantity !== undefined) {
    if (patch.quantityStep !== undefined) set.push(sql`quantity_step = ${patch.quantityStep}`);
    if (patch.minQuantity !== undefined) set.push(sql`min_quantity = ${patch.minQuantity}`);
    if (patch.maxQuantity !== undefined) set.push(sql`max_quantity = ${patch.maxQuantity}`);
  }
  return set;
}

function variantClauses(patch: VariantPatch): RawBuilder<unknown>[] {
  const set: RawBuilder<unknown>[] = [];
  if (patch.titleAr !== undefined) set.push(sql`title_ar = ${patch.titleAr}`);
  if (patch.titleEn !== undefined) set.push(sql`title_en = ${patch.titleEn}`);
  if (patch.priceMinor !== undefined) set.push(sql`price_amount = ${patch.priceMinor.toString()}::bigint`);
  if (patch.compareAtMinor !== undefined) set.push(sql`compare_at_amount = ${patch.compareAtMinor === null ? null : patch.compareAtMinor.toString()}::bigint`);
  if (patch.sku !== undefined) set.push(sql`sku = ${patch.sku}`);
  if (patch.disabled !== undefined) set.push(sql`disabled = ${patch.disabled}`);
  if (patch.costMinor !== undefined) set.push(sql`cost_amount = ${patch.costMinor === null ? null : patch.costMinor.toString()}::bigint`);
  if (patch.barcode !== undefined) set.push(sql`barcode = ${patch.barcode}`);
  if (patch.weightGrams !== undefined) set.push(sql`weight_grams = ${patch.weightGrams}::integer`);
  if (patch.imageId !== undefined) set.push(sql`image_id = ${patch.imageId}::uuid`);
  return set;
}

export function productMethods(tx: Tx, storeId: string): ProductMethods {
  let currency: CurrencyCode | undefined;

  const readCurrency = async (): Promise<CurrencyCode> => {
    if (currency !== undefined) return currency;
    const r = await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx);
    currency = toCurrency(r.rows[0]?.currency ?? '');
    return currency;
  };

  return {
    currency: readCurrency,

    async product(id): Promise<ProductView | undefined> {
      if (!isUuid(id)) return undefined;
      const found = await sql<ProductRow>`SELECT ${PRODUCT_COLUMNS} FROM catalog_products WHERE store_id = ${storeId} AND id = ${id}`.execute(tx);
      const row = found.rows[0];
      if (row === undefined) return undefined;
      const options = await sql<OptionRow>`
        SELECT o.name_ar, o.name_en, o.values_ar, o.values_en,
               ARRAY(SELECT ov.id FROM catalog_option_values ov
                      WHERE ov.store_id = o.store_id AND ov.product_id = o.product_id AND ov.option_position = o.position AND ov.archived_at IS NULL
                      ORDER BY ov.position) AS value_ids
          FROM catalog_product_options o
         WHERE o.store_id = ${storeId} AND o.product_id = ${id} ORDER BY o.position`.execute(tx);
      const variants = await sql<VariantRow>`
        SELECT id, position, title_ar, title_en, option_values_ar, option_values_en, option_value_ids, disabled, price_amount, compare_at_amount, sku, available,
               cost_amount::text AS cost_amount, barcode, weight_grams, image_id
        FROM catalog_variants WHERE store_id = ${storeId} AND product_id = ${id} AND archived_at IS NULL ORDER BY position, id`.execute(tx);
      const images = await sql<ImageRow>`
        SELECT id, media_id, position, src, alt_ar, alt_en, width, height
        FROM catalog_product_images WHERE store_id = ${storeId} AND product_id = ${id} ORDER BY position, id`.execute(tx);
      return toProduct(row, options.rows, variants.rows, images.rows, await readCurrency());
    },

    async products(filter: ProductFilter) {
      const where = sql`store_id = ${storeId} ${filter.status === undefined ? sql`` : sql`AND status = ${filter.status}`}`;
      const after = filter.after === undefined ? sql`` : sql`AND (created_at, id) < (${filter.after.at}::timestamptz, ${filter.after.id}::uuid)`;
      // One row more than the page: its presence is what says there is a next page.
      const rows = await sql<SummaryRow>`
        SELECT id, handle, status, title_ar, title_en, variant_count, version, created_at,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
          FROM catalog_products
         WHERE ${where} ${after}
         ORDER BY created_at DESC, id DESC LIMIT ${filter.limit + 1}`.execute(tx);
      const counted = await sql<{ n: number }>`SELECT count(*)::int AS n FROM catalog_products WHERE ${where}`.execute(tx);
      const page = rows.rows.slice(0, filter.limit);
      const last = page.at(-1);
      const next: Cursor | null = rows.rows.length > filter.limit && last !== undefined ? { at: last.cursor_at, id: last.id } : null;
      return { items: page.map(toSummary), total: counted.rows[0]?.n ?? 0, next };
    },

    async handleInUse(handle) {
      const r = await sql`SELECT 1 FROM catalog_products WHERE store_id = ${storeId} AND handle = ${handle}`.execute(tx);
      return (r.rows.length) > 0;
    },

    async handlesInUse(handles) {
      if (handles.length === 0) return new Set();
      const r = await sql<{ handle: string }>`SELECT handle FROM catalog_products WHERE store_id = ${storeId} AND handle = ANY(${[...handles]}::text[])`.execute(tx);
      return new Set(r.rows.map((row) => row.handle));
    },

    async skusInUse(skus) {
      if (skus.length === 0) return new Set();
      const r = await sql<{ sku: string }>`SELECT lower(sku) AS sku FROM catalog_variants WHERE store_id = ${storeId} AND lower(sku) = ANY(${skus.map((s) => s.toLowerCase())}::text[])`.execute(tx);
      return new Set(r.rows.map((row) => row.sku));
    },

    async productCapacity() {
      const used = await sql<{ n: number }>`SELECT count(*)::int AS n FROM catalog_products WHERE store_id = ${storeId}`.execute(tx);
      const cap = await sql<{ cap: number | null }>`SELECT o_max_products AS cap FROM plan_of_store(${storeId}::uuid)`.execute(tx);
      return { used: used.rows[0]?.n ?? 0, limit: cap.rows[0]?.cap ?? null };
    },

    async jobProductIds(jobId) {
      if (!isUuid(jobId)) return [];
      const r = await sql<{ id: string }>`SELECT id FROM catalog_products WHERE store_id = ${storeId} AND created_by_job = ${jobId} ORDER BY created_at, id`.execute(tx);
      return r.rows.map((row) => row.id);
    },

    async jobCollectionIds(jobId) {
      if (!isUuid(jobId)) return [];
      const r = await sql<{ id: string }>`SELECT id FROM catalog_collections WHERE store_id = ${storeId} AND created_by_job = ${jobId} ORDER BY created_at, id`.execute(tx);
      return r.rows.map((row) => row.id);
    },

    async lookupHandle(handle): Promise<HandleLookup> {
      const live = await sql<{ id: string }>`SELECT id FROM catalog_products WHERE store_id = ${storeId} AND handle = ${handle}`.execute(tx);
      const product = live.rows[0];
      if (product !== undefined) return { kind: 'product', id: product.id };
      const moved = await sql<{ handle: string }>`
        SELECT p.handle FROM catalog_product_redirects r
        JOIN catalog_products p ON p.store_id = r.store_id AND p.id = r.product_id
        WHERE r.store_id = ${storeId} AND r.old_handle = ${handle}`.execute(tx);
      const target = moved.rows[0];
      return target === undefined ? { kind: 'none' } : { kind: 'redirect', handle: target.handle };
    },

    async insertProduct(p) {
      await sql`
        INSERT INTO catalog_products (store_id, id, handle, status, title_ar, title_en, description_ar, description_en,
          seo_title_ar, seo_title_en, seo_description_ar, seo_description_en, created_at, updated_at, created_by_job)
        VALUES (${storeId}, ${p.id}, ${p.handle}, 'draft', ${p.titleAr}, ${p.titleEn}, ${p.descriptionAr}, ${p.descriptionEn},
          ${p.seoTitleAr}, ${p.seoTitleEn}, ${p.seoDescriptionAr}, ${p.seoDescriptionEn}, ${p.at}, ${p.at}, ${p.createdByJob ?? null}::uuid)`.execute(tx);
    },

    async updateProduct(id, patch, at) {
      const set = [sql`version = version + 1`, sql`updated_at = ${at}`, ...setClauses(patch)];
      const r = await sql<{ version: number }>`
        UPDATE catalog_products SET ${sql.join(set)} WHERE store_id = ${storeId} AND id = ${id} RETURNING version`.execute(tx);
      return r.rows[0]?.version ?? 0;
    },

    async insertVariants(productId, variants) {
      if (variants.length === 0) return;
      const wire = JSON.stringify(variants.map((v) => ({
        id: v.id,
        position: v.position,
        titleAr: v.titleAr,
        titleEn: v.titleEn,
        valuesAr: v.optionValuesAr,
        valuesEn: v.optionValuesEn,
        valueIds: v.optionValueIds,
        price: v.priceMinor.toString(),
        compareAt: v.compareAtMinor === null ? null : v.compareAtMinor.toString(),
        cost: v.costMinor === undefined || v.costMinor === null ? null : v.costMinor.toString(),
        barcode: v.barcode ?? '',
        weight: v.weightGrams ?? null,
      })));
      await sql`
        INSERT INTO catalog_variants (store_id, id, product_id, position, title_ar, title_en, option_values_ar, option_values_en, option_value_ids, price_amount, compare_at_amount, cost_amount, barcode, weight_grams)
        SELECT ${storeId}, (t.v->>'id')::uuid, ${productId}, (t.v->>'position')::integer, t.v->>'titleAr', t.v->>'titleEn',
               ARRAY(SELECT jsonb_array_elements_text(t.v->'valuesAr')), ARRAY(SELECT jsonb_array_elements_text(t.v->'valuesEn')),
               ARRAY(SELECT jsonb_array_elements_text(t.v->'valueIds')::uuid),
               (t.v->>'price')::bigint, (t.v->>'compareAt')::bigint, (t.v->>'cost')::bigint, t.v->>'barcode', (t.v->>'weight')::integer
        FROM jsonb_array_elements(${wire}::jsonb) WITH ORDINALITY AS t (v, n)
        ORDER BY t.n`.execute(tx);
    },

    async positionVariants(positions) {
      if (positions.length === 0) return;
      await sql`
        UPDATE catalog_variants v SET position = t.position
        FROM unnest(${positions.map((p) => p.id)}::uuid[], ${positions.map((p) => p.position)}::integer[]) AS t (id, position)
        WHERE v.store_id = ${storeId} AND v.id = t.id`.execute(tx);
    },

    async updateVariant(variantId, patch) {
      const set = variantClauses(patch);
      if (set.length === 0) return;
      await sql`UPDATE catalog_variants SET ${sql.join(set)} WHERE store_id = ${storeId} AND id = ${variantId}`.execute(tx);
    },
  };
}
