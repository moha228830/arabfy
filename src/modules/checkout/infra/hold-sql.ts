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
import { couponOf, variantOf, zoneOf, type CouponRow, type VariantRow, type ZoneRow } from './rows.ts';

const COUPON_COLUMNS = sql.raw('id, code, kind, percent::text AS percent, amount::text AS amount, max_uses, expires_at, created_at, updated_at');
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
               p.max_quantity, p.unit_ar, p.unit_en,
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

    async lockCouponByCode(code) {
      const r = await sql<CouponRow>`
        SELECT ${COUPON_COLUMNS} FROM coupons WHERE store_id = ${storeId} AND lower(code) = lower(${code}) FOR UPDATE`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : couponOf(row);
    },

    async couponByCode(code) {
      const r = await sql<CouponRow>`SELECT ${COUPON_COLUMNS} FROM coupons WHERE store_id = ${storeId} AND lower(code) = lower(${code})`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : couponOf(row);
    },

    async heldUses(couponId) {
      const r = await sql<{ n: number }>`
        SELECT count(*)::integer AS n FROM coupon_redemptions
         WHERE store_id = ${storeId} AND coupon_id = ${couponId}::uuid AND released_at IS NULL`.execute(tx);
      return r.rows[0]?.n ?? 0;
    },

    async holdCoupon(input) {
      const r = await sql`
        INSERT INTO coupon_redemptions (store_id, order_id, coupon_id, discount_amount, held_at)
        VALUES (${storeId}, ${input.orderId}::uuid, ${input.couponId}::uuid, ${input.discountMinor.toString()}::bigint, ${input.at}::timestamptz)
        ON CONFLICT (store_id, order_id) DO NOTHING
        RETURNING order_id`.execute(tx);
      return r.rows.length > 0;
    },

    async releaseCoupon(orderId, at) {
      const r = await sql`
        UPDATE coupon_redemptions SET released_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid AND released_at IS NULL
        RETURNING order_id`.execute(tx);
      return r.rows.length > 0;
    },
  };
}
