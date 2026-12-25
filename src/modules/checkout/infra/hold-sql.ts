// The statements the order transaction's pricing runs (the `CheckoutHold`): the
// price of a variant now, the zone, the cash-on-delivery fee, and the coupon's
// lock and redemption. They read the catalog's tables directly on the given
// transaction (row level security scopes them to the store), because the
// catalog's public surface has no price read on someone else's transaction.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { HoldData } from '../application/ports.ts';
import { couponOf, variantOf, zoneOf, type CouponRow, type VariantRow, type ZoneRow } from './rows.ts';

const COUPON_COLUMNS = sql.raw('id, code, kind, percent::text AS percent, amount::text AS amount, max_uses, expires_at, created_at, updated_at');
const ZONE_COLUMNS = sql.raw('id, name_ar, name_en, fee_amount::text AS fee_amount, free_threshold::text AS free_threshold, active, archived_at, created_at, updated_at');

export function holdMethods(tx: Tx, storeId: string): HoldData {
  return {
    async currency() {
      const r = await sql<{ currency: string }>`SELECT currency FROM store_profile WHERE store_id = ${storeId}`.execute(tx);
      return r.rows[0]?.currency;
    },

    async variants(ids) {
      if (ids.length === 0) return [];
      const r = await sql<VariantRow>`
        SELECT v.id, v.product_id, p.handle, (p.published AND v.archived_at IS NULL AND NOT v.disabled) AS published, p.title_ar, p.title_en,
               v.title_ar AS variant_title_ar, v.title_en AS variant_title_en, v.sku,
               v.price_amount::text AS price_amount, v.available,
               (SELECT i.src FROM catalog_product_images i
                 WHERE i.store_id = v.store_id AND i.product_id = v.product_id
                 ORDER BY i.position, i.id LIMIT 1) AS image_src
          FROM catalog_variants v
          JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id
         WHERE v.store_id = ${storeId} AND v.id = ANY(${[...ids]}::uuid[])`.execute(tx);
      return r.rows.map(variantOf);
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

    async codSettings() {
      const r = await sql<{ enabled: boolean; fee: string }>`
        SELECT cod_fee_enabled AS enabled, cod_fee_amount::text AS fee FROM checkout_settings WHERE store_id = ${storeId}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? { enabled: false, feeMinor: 0n } : { enabled: row.enabled, feeMinor: BigInt(row.fee) };
    },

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
