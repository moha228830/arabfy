// The merchant's coupons, delivery zones and cash-on-delivery fee on Postgres.
// Lists page by id (a UUIDv7: oldest first, so a cursor is the last id seen).
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { MerchantData } from '../application/ports.ts';
import { listedCouponOf, zoneOf, type ListedCouponRow, type ZoneRow } from './rows.ts';

const COUPON_LISTED = sql.raw(`c.id, c.code, c.kind, c.percent::text AS percent, c.amount::text AS amount, c.max_uses, c.expires_at, c.created_at, c.updated_at,
  (SELECT count(*)::integer FROM coupon_redemptions r
    WHERE r.store_id = c.store_id AND r.coupon_id = c.id AND r.released_at IS NULL) AS used_count`);
const ZONE_COLUMNS = sql.raw('id, name_ar, name_en, fee_amount::text AS fee_amount, free_threshold::text AS free_threshold, active, archived_at, created_at, updated_at');

export function merchantMethods(tx: Tx, storeId: string): MerchantData {
  return {
    async listCoupons(after, limit) {
      const r = await sql<ListedCouponRow>`
        SELECT ${COUPON_LISTED} FROM coupons c
         WHERE c.store_id = ${storeId} AND (${after ?? null}::uuid IS NULL OR c.id > ${after ?? null}::uuid)
         ORDER BY c.id LIMIT ${limit}`.execute(tx);
      return r.rows.map(listedCouponOf);
    },

    async coupon(id) {
      const r = await sql<ListedCouponRow>`SELECT ${COUPON_LISTED} FROM coupons c WHERE c.store_id = ${storeId} AND c.id = ${id}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : listedCouponOf(row);
    },

    async insertCoupon(id, f, at) {
      await sql`
        INSERT INTO coupons (store_id, id, code, kind, percent, amount, max_uses, expires_at, created_at, updated_at)
        VALUES (${storeId}, ${id}::uuid, ${f.code}, ${f.kind}, ${f.percent}::numeric, ${f.amountMinor?.toString() ?? null}::bigint,
                ${f.maxUses}::integer, ${f.expiresAt}::timestamptz, ${at}::timestamptz, ${at}::timestamptz)`.execute(tx);
    },

    async updateCoupon(id, f, at) {
      const r = await sql`
        UPDATE coupons SET code = ${f.code}, kind = ${f.kind}, percent = ${f.percent}::numeric, amount = ${f.amountMinor?.toString() ?? null}::bigint,
               max_uses = ${f.maxUses}::integer, expires_at = ${f.expiresAt}::timestamptz, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND id = ${id}::uuid RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async deleteCoupon(id) {
      const r = await sql`DELETE FROM coupons WHERE store_id = ${storeId} AND id = ${id}::uuid RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async listZones(after, limit) {
      const r = await sql<ZoneRow>`
        SELECT ${ZONE_COLUMNS} FROM delivery_zones
         WHERE store_id = ${storeId} AND archived_at IS NULL AND (${after ?? null}::uuid IS NULL OR id > ${after ?? null}::uuid)
         ORDER BY id LIMIT ${limit}`.execute(tx);
      return r.rows.map(zoneOf);
    },

    async activeZones() {
      const r = await sql<ZoneRow>`SELECT ${ZONE_COLUMNS} FROM delivery_zones WHERE store_id = ${storeId} AND active AND archived_at IS NULL ORDER BY id LIMIT 200`.execute(tx);
      return r.rows.map(zoneOf);
    },

    async insertZone(id, f, at) {
      await sql`
        INSERT INTO delivery_zones (store_id, id, name_ar, name_en, fee_amount, free_threshold, active, created_at, updated_at)
        VALUES (${storeId}, ${id}::uuid, ${f.nameAr}, ${f.nameEn}, ${f.feeMinor.toString()}::bigint, ${f.freeThresholdMinor?.toString() ?? null}::bigint,
                ${f.active}, ${at}::timestamptz, ${at}::timestamptz)`.execute(tx);
    },

    async updateZone(id, f, at) {
      const r = await sql`
        UPDATE delivery_zones SET name_ar = ${f.nameAr}, name_en = ${f.nameEn}, fee_amount = ${f.feeMinor.toString()}::bigint,
               free_threshold = ${f.freeThresholdMinor?.toString() ?? null}::bigint, active = ${f.active}, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND id = ${id}::uuid AND archived_at IS NULL RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async archiveZone(id, at) {
      const r = await sql`
        UPDATE delivery_zones SET active = false, archived_at = ${at}::timestamptz, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND id = ${id}::uuid AND archived_at IS NULL RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async saveCodSettings(settings, at) {
      await sql`
        INSERT INTO checkout_settings (store_id, cod_fee_enabled, cod_fee_amount, updated_at)
        VALUES (${storeId}, ${settings.enabled}, ${settings.feeMinor.toString()}::bigint, ${at}::timestamptz)
        ON CONFLICT (store_id) DO UPDATE SET cod_fee_enabled = EXCLUDED.cod_fee_enabled, cod_fee_amount = EXCLUDED.cod_fee_amount, updated_at = EXCLUDED.updated_at`.execute(tx);
    },
  };
}
