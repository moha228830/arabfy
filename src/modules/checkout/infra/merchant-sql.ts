// The merchant's coupons, delivery zones and cash-on-delivery fee on Postgres.
// Lists page by id (a UUIDv7: oldest first, so a cursor is the last id seen).
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { MerchantData } from '../application/ports.ts';
import { COD_METHOD } from '../../orders/index.ts';
import { methodRows, saveMethodRow, writeOlderFee } from './payment-sql.ts';
import { COUPON_COLUMNS, couponOf, zoneOf, type CouponRow, type ZoneRow } from './rows.ts';

const ZONE_COLUMNS = sql.raw('id, name_ar, name_en, fee_amount::text AS fee_amount, free_threshold::text AS free_threshold, active, archived_at, created_at, updated_at');

export function merchantMethods(tx: Tx, storeId: string): MerchantData {
  return {
    async listCoupons(after, limit) {
      const r = await sql<CouponRow>`
        SELECT ${COUPON_COLUMNS} FROM coupons
         WHERE store_id = ${storeId} AND (${after ?? null}::uuid IS NULL OR id > ${after ?? null}::uuid)
         ORDER BY id LIMIT ${limit}`.execute(tx);
      return r.rows.map(couponOf);
    },

    async coupon(id) {
      const r = await sql<CouponRow>`SELECT ${COUPON_COLUMNS} FROM coupons WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : couponOf(row);
    },

    async insertCoupon(id, f, at) {
      await sql`
        INSERT INTO coupons (store_id, id, code, title, kind, percent, amount, buy_quantity, get_quantity, get_percent, scope, scope_ids, combinable, automatic, active,
                             max_uses, starts_at, expires_at, min_subtotal, min_quantity, first_order_only, segment_id, per_customer_limit, created_at, updated_at)
        VALUES (${storeId}, ${id}::uuid, ${f.code}, ${f.title}, ${f.kind}, ${f.percent}::numeric, ${f.amountMinor?.toString() ?? null}::bigint,
                ${f.buyQuantity}::integer, ${f.getQuantity}::integer, ${f.getPercent}::numeric, ${f.scope}, ${[...f.scopeIds]}::uuid[], ${f.combinable}, ${f.automatic}, ${f.active},
                ${f.maxUses}::integer, ${f.startsAt}::timestamptz, ${f.expiresAt}::timestamptz, ${f.minSubtotalMinor?.toString() ?? null}::bigint, ${f.minQuantity}::integer,
                ${f.firstOrderOnly}, ${f.segmentId}::uuid, ${f.perCustomerLimit}::integer, ${at}::timestamptz, ${at}::timestamptz)`.execute(tx);
    },

    async updateCoupon(id, f, at) {
      const r = await sql`
        UPDATE coupons SET code = ${f.code}, title = ${f.title}, kind = ${f.kind}, percent = ${f.percent}::numeric, amount = ${f.amountMinor?.toString() ?? null}::bigint,
               buy_quantity = ${f.buyQuantity}::integer, get_quantity = ${f.getQuantity}::integer, get_percent = ${f.getPercent}::numeric,
               scope = ${f.scope}, scope_ids = ${[...f.scopeIds]}::uuid[], combinable = ${f.combinable}, automatic = ${f.automatic}, active = ${f.active},
               max_uses = ${f.maxUses}::integer, starts_at = ${f.startsAt}::timestamptz, expires_at = ${f.expiresAt}::timestamptz,
               min_subtotal = ${f.minSubtotalMinor?.toString() ?? null}::bigint, min_quantity = ${f.minQuantity}::integer, first_order_only = ${f.firstOrderOnly},
               segment_id = ${f.segmentId}::uuid, per_customer_limit = ${f.perCustomerLimit}::integer, updated_at = ${at}::timestamptz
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

    paymentMethodRows: () => methodRows(tx, storeId),

    async codSettings() {
      const r = await sql<{ enabled: boolean; fee: string }>`SELECT cod_fee_enabled AS enabled, cod_fee_amount::text AS fee FROM checkout_settings WHERE store_id = ${storeId}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? { enabled: false, feeMinor: 0n } : { enabled: row.enabled, feeMinor: BigInt(row.fee) };
    },

    async savePaymentMethods(rows, at) {
      for (const row of rows) await saveMethodRow(tx, storeId, row, at);
      // A version still running reads the fee from the older columns: they follow the cod row (on while it is above nothing).
      const cod = rows.find((r) => r.method === COD_METHOD);
      if (cod !== undefined) await writeOlderFee(tx, storeId, { enabled: cod.feeMinor > 0n, feeMinor: cod.feeMinor }, at);
    },

    async saveCodSettings(settings, at) {
      await writeOlderFee(tx, storeId, settings, at);
      // The cod row keeps its switch and its limits; its fee is what the store was charging (nothing while the older switch is off).
      const cod = (await methodRows(tx, storeId)).find((m) => m.method === COD_METHOD);
      await saveMethodRow(tx, storeId, { method: COD_METHOD, enabled: cod?.enabled ?? true, minTotalMinor: cod?.minTotalMinor ?? null, maxTotalMinor: cod?.maxTotalMinor ?? null, feeMinor: settings.enabled ? settings.feeMinor : 0n }, at);
    },
  };
}
