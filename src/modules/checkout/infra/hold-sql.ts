// The statements the order transaction's pricing runs (the `CheckoutHold`): the
// price of a variant now, the zone, the cash-on-delivery fee, and the coupon's
// lock and redemption. They read the catalog's tables directly on the given
// transaction (row level security scopes them to the store), because the
// catalog's public surface has no price read on someone else's transaction.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { HoldData } from '../application/ports.ts';
import type { AddonGroupFacts } from '../domain/addons.ts';
import { DEFAULT_LINE_QUANTITY_CAP } from '../domain/totals.ts';
import { paymentSetup } from './payment-sql.ts';
import { taxFacts } from './tax-sql.ts';
import { shippingReads, slotHold } from './shipping-sql.ts';
import { COUPON_COLUMNS, couponOf, variantOf, zoneOf, type CouponRow, type VariantRow, type ZoneRow } from './rows.ts';

const ZONE_COLUMNS = sql.raw('id, name_ar, name_en, fee_amount::text AS fee_amount, free_threshold::text AS free_threshold, active, archived_at, created_at, updated_at');

interface AddonRow {
  readonly id: string;
  readonly product_id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly min_choices: number;
  readonly max_choices: number;
  readonly option_id: string | null;
  readonly option_name_ar: string | null;
  readonly option_name_en: string | null;
  readonly delta: string | null;
}

/** The rows of the join, one per option, as groups with their options. */
function groupsOf(rows: readonly AddonRow[]): readonly AddonGroupFacts[] {
  const groups = new Map<string, { facts: Omit<AddonGroupFacts, 'options'>; options: AddonGroupFacts['options'][number][] }>();
  for (const row of rows) {
    const group = groups.get(row.id) ?? { facts: { id: row.id, productId: row.product_id, nameAr: row.name_ar, nameEn: row.name_en, minChoices: row.min_choices, maxChoices: row.max_choices }, options: [] };
    groups.set(row.id, group);
    if (row.option_id !== null) group.options.push({ id: row.option_id, nameAr: row.option_name_ar ?? '', nameEn: row.option_name_en ?? '', deltaMinor: BigInt(row.delta ?? '0') });
  }
  return [...groups.values()].map((g) => ({ ...g.facts, options: g.options }));
}

export function holdMethods(tx: Tx, storeId: string): HoldData {
  return {
    ...shippingReads(tx, storeId),
    ...slotHold(tx, storeId),
    async currency() {
      const r = await sql<{ currency: string }>`SELECT currency FROM store_profile WHERE store_id = ${storeId}`.execute(tx);
      return r.rows[0]?.currency;
    },

    async variants(ids) {
      if (ids.length === 0) return [];
      const r = await sql<VariantRow>`
        SELECT v.id, v.product_id, p.handle, (p.published AND catalog_live(p.publish_at, p.unpublish_at) AND v.archived_at IS NULL AND NOT v.disabled) AS published, p.title_ar, p.title_en,
               v.title_ar AS variant_title_ar, v.title_en AS variant_title_en, v.sku,
               v.price_amount::text AS price_amount, v.available,
               p.preorder, to_char(p.preorder_expected_on, 'YYYY-MM-DD') AS preorder_expected_on, p.sold_by_weight, p.quantity_step, p.min_quantity,
               p.max_quantity, p.unit_ar, p.unit_en, v.weight_grams,
               (SELECT i.src FROM catalog_product_images i
                 WHERE i.store_id = v.store_id AND i.product_id = v.product_id
                 ORDER BY i.position, i.id LIMIT 1) AS image_src
          FROM catalog_variants v
          JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id
         WHERE v.store_id = ${storeId} AND v.id = ANY(${[...ids]}::uuid[])`.execute(tx);
      return r.rows.map(variantOf);
    },

    async addonGroups(productIds) {
      if (productIds.length === 0) return [];
      const r = await sql<AddonRow>`
        SELECT g.id, g.product_id, g.name_ar, g.name_en, g.min_choices, g.max_choices,
               o.id AS option_id, o.name_ar AS option_name_ar, o.name_en AS option_name_en, o.price_delta_amount::text AS delta
          FROM catalog_addon_groups g
          LEFT JOIN catalog_addon_options o ON o.store_id = g.store_id AND o.group_id = g.id
         WHERE g.store_id = ${storeId} AND g.product_id = ANY(${[...productIds]}::uuid[])
         ORDER BY g.product_id, g.position, g.id, o.position, o.id`.execute(tx);
      return groupsOf(r.rows);
    },

    async lineQuantityCap() {
      const r = await sql<{ line_quantity_cap: number }>`SELECT line_quantity_cap FROM order_settings WHERE store_id = ${storeId}`.execute(tx);
      return r.rows[0]?.line_quantity_cap ?? DEFAULT_LINE_QUANTITY_CAP;
    },

    async zone(id) {
      const r = await sql<ZoneRow>`SELECT ${ZONE_COLUMNS} FROM delivery_zones WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : zoneOf(row);
    },

    async activeZoneCount() {
      const r = await sql<{ n: number }>`SELECT count(*)::integer AS n FROM delivery_zones WHERE store_id = ${storeId} AND active`.execute(tx);
      return r.rows[0]?.n ?? 0;
    },

    paymentSetup: () => paymentSetup(tx, storeId),

    taxFacts: (productIds) => taxFacts(tx, storeId, productIds),

    async discountsFor(code) {
      const r = await sql<CouponRow>`
        SELECT ${COUPON_COLUMNS} FROM coupons
         WHERE store_id = ${storeId}
           AND ((automatic AND active) OR (${code ?? null}::text IS NOT NULL AND code IS NOT NULL AND lower(code) = lower(${code ?? null}::text)))
         ORDER BY created_at, id`.execute(tx);
      return r.rows.map(couponOf);
    },

    async customerStanding(phone) {
      const mine = await sql<{ orders_count: number; spent_minor: string; last_order_at: Date | null }>`
        SELECT count(*)::integer AS orders_count,
               coalesce(sum(total_minor) FILTER (WHERE status NOT IN ('rejected', 'expired', 'cancelled', 'returned')), 0)::text AS spent_minor,
               max(created_at) AS last_order_at
          FROM orders WHERE store_id = ${storeId} AND phone = ${phone}`.execute(tx);
      const kept = await sql<{ tags: string[] | null; cities: string[] | null }>`
        SELECT (SELECT c.tags FROM customers c WHERE c.store_id = ${storeId} AND c.phone = ${phone} AND c.erased_at IS NULL) AS tags,
               (SELECT array_agg(DISTINCT a.city) FROM order_addresses a JOIN orders o ON o.store_id = a.store_id AND o.id = a.order_id
                 WHERE o.store_id = ${storeId} AND o.phone = ${phone}) AS cities`.execute(tx);
      const row = mine.rows[0];
      return {
        ordersCount: row?.orders_count ?? 0,
        spentMinor: BigInt(row?.spent_minor ?? '0'),
        lastOrderAt: row?.last_order_at ?? null,
        tags: kept.rows[0]?.tags ?? [],
        cities: kept.rows[0]?.cities ?? [],
      };
    },

    async segmentRules(ids) {
      if (ids.length === 0) return new Map();
      const r = await sql<{ id: string; rules: unknown }>`SELECT id, rules FROM customer_segments WHERE store_id = ${storeId} AND id = ANY(${[...ids]}::uuid[])`.execute(tx);
      return new Map(r.rows.map((row) => [row.id, row.rules]));
    },

    async customerUses(phone, couponIds) {
      if (couponIds.length === 0) return new Map();
      const r = await sql<{ coupon_id: string; used: number }>`
        SELECT coupon_id, used FROM discount_customer_uses WHERE store_id = ${storeId} AND phone = ${phone} AND coupon_id = ANY(${[...couponIds]}::uuid[])`.execute(tx);
      return new Map(r.rows.map((row) => [row.coupon_id, row.used]));
    },

    async collectionsOf(productIds) {
      if (productIds.length === 0) return new Map();
      const r = await sql<{ product_id: string; collection_id: string }>`
        SELECT product_id, collection_id FROM catalog_collection_products WHERE store_id = ${storeId} AND product_id = ANY(${[...productIds]}::uuid[])`.execute(tx);
      const by = new Map<string, string[]>();
      for (const row of r.rows) by.set(row.product_id, [...(by.get(row.product_id) ?? []), row.collection_id]);
      return by;
    },

    async holdDiscounts(input) {
      // This code writes the uses itself, each through the claim: the redemption row must not mirror itself into one.
      await sql`SELECT set_config('app.discount_claims', 'on', true)`.execute(tx);
      const held = await sql`
        INSERT INTO coupon_redemptions (store_id, order_id, coupon_id, discount_amount, held_at)
        VALUES (${storeId}, ${input.orderId}::uuid, ${input.primaryId}::uuid, ${input.discountMinor.toString()}::bigint, ${input.at}::timestamptz)
        ON CONFLICT (store_id, order_id) DO NOTHING
        RETURNING order_id`.execute(tx);
      if (held.rows.length === 0) return 'already_held';
      // Always in the order of the discounts' ids, so two orders taking the same discounts never wait on each other in a circle.
      for (const one of input.applied.toSorted((x, y) => (x.couponId < y.couponId ? -1 : x.couponId > y.couponId ? 1 : 0))) {
        // The use is taken by the trigger of this table, in ONE conditional update of the counter; a limit that is reached
        // skips the row, and nothing comes back.
        const taken = await sql`
          INSERT INTO discount_uses (store_id, order_id, coupon_id, amount_minor, phone, held_at)
          VALUES (${storeId}, ${input.orderId}::uuid, ${one.couponId}::uuid, ${one.amountMinor.toString()}::bigint, ${input.phone}, ${input.at}::timestamptz)
          RETURNING coupon_id`.execute(tx);
        if (taken.rows.length === 0) {
          const state = await sql<{ full: boolean }>`
            SELECT (max_uses IS NOT NULL AND used_count >= max_uses) AS "full" FROM coupons WHERE store_id = ${storeId} AND id = ${one.couponId}::uuid`.execute(tx);
          return { couponId: one.couponId, why: state.rows[0]?.full === true ? 'used_up' : 'customer_limit' };
        }
      }
      return undefined;
    },

    async releaseCoupon(orderId, at) {
      const r = await sql`
        UPDATE coupon_redemptions SET released_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid AND released_at IS NULL
        RETURNING order_id`.execute(tx);
      return r.rows.length > 0;
    },

    async retakeCoupon(orderId) {
      await sql`UPDATE coupon_redemptions SET released_at = NULL WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid AND released_at IS NOT NULL`.execute(tx);
    },
  };
}
