// The merchant's shipping data on Postgres (spec 18.7): methods with their bands, the areas of a zone, pickup locations with their
// hours, and slots. Runs on the merchant's own transaction.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { ShippingMerchantData } from '../application/shipping-ports.ts';
import { LOCATION_SELECT, SLOT_COLUMNS, locationOf, readMethods, slotOf, type LocationRow } from './shipping-sql.ts';

export function shippingMerchantMethods(tx: Tx, storeId: string): ShippingMerchantData {
  async function writeBands(id: string, bands: readonly { readonly upToMinor: bigint | null; readonly feeMinor: bigint }[]): Promise<void> {
    await sql`DELETE FROM delivery_method_bands WHERE store_id = ${storeId} AND method_id = ${id}::uuid`.execute(tx);
    for (const [position, band] of bands.entries()) {
      await sql`
        INSERT INTO delivery_method_bands (store_id, method_id, position, up_to, fee_amount)
        VALUES (${storeId}, ${id}::uuid, ${position}, ${band.upToMinor === null ? null : band.upToMinor.toString()}::bigint, ${band.feeMinor.toString()}::bigint)`.execute(tx);
    }
  }

  async function writeHours(id: string, hours: readonly { readonly weekday: number; readonly opens: string; readonly closes: string }[]): Promise<void> {
    await sql`DELETE FROM pickup_hours WHERE store_id = ${storeId} AND location_id = ${id}::uuid`.execute(tx);
    for (const h of hours) {
      await sql`INSERT INTO pickup_hours (store_id, location_id, weekday, opens, closes) VALUES (${storeId}, ${id}::uuid, ${h.weekday}, ${h.opens}::time, ${h.closes}::time)`.execute(tx);
    }
  }

  return {
    listMethods: (zoneId) => readMethods(tx, storeId, zoneId, false),

    async insertMethod(id, f, at) {
      await sql`
        INSERT INTO delivery_methods (store_id, id, zone_id, name_ar, name_en, kind, fee_amount, free_threshold, active, position, created_at, updated_at)
        VALUES (${storeId}, ${id}::uuid, ${f.zoneId}::uuid, ${f.nameAr}, ${f.nameEn}, ${f.kind}, ${f.feeMinor === null ? null : f.feeMinor.toString()}::bigint,
                ${f.freeThresholdMinor === null ? null : f.freeThresholdMinor.toString()}::bigint, ${f.active}, ${f.position}, ${at}::timestamptz, ${at}::timestamptz)`.execute(tx);
      await writeBands(id, f.bands);
    },

    async updateMethod(id, f, at) {
      const r = await sql`
        UPDATE delivery_methods SET name_ar = ${f.nameAr}, name_en = ${f.nameEn}, kind = ${f.kind}, fee_amount = ${f.feeMinor === null ? null : f.feeMinor.toString()}::bigint,
               free_threshold = ${f.freeThresholdMinor === null ? null : f.freeThresholdMinor.toString()}::bigint, active = ${f.active}, position = ${f.position}, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND id = ${id}::uuid AND zone_id = ${f.zoneId}::uuid AND archived_at IS NULL RETURNING id`.execute(tx);
      if (r.rows.length === 0) return false;
      await writeBands(id, f.bands);
      return true;
    },

    async archiveMethod(id, at) {
      const r = await sql`UPDATE delivery_methods SET active = false, archived_at = ${at}::timestamptz, updated_at = ${at}::timestamptz WHERE store_id = ${storeId} AND id = ${id}::uuid AND archived_at IS NULL RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async listAreas(zoneId) {
      const r = await sql<{ id: string; zone_id: string; country: string; region: string; city: string }>`
        SELECT id, zone_id, country, region, city FROM delivery_zone_areas WHERE store_id = ${storeId} AND zone_id = ${zoneId}::uuid ORDER BY country, region, city, id LIMIT 500`.execute(tx);
      return r.rows.map((a) => ({ id: a.id, zoneId: a.zone_id, country: a.country, region: a.region, city: a.city }));
    },

    async insertArea(id, area) {
      await sql`INSERT INTO delivery_zone_areas (store_id, id, zone_id, country, region, city) VALUES (${storeId}, ${id}::uuid, ${area.zoneId}::uuid, ${area.country}, ${area.region}, ${area.city})`.execute(tx);
    },

    async deleteArea(id) {
      const r = await sql`DELETE FROM delivery_zone_areas WHERE store_id = ${storeId} AND id = ${id}::uuid RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async listLocations() {
      const r = await sql<LocationRow>`${LOCATION_SELECT(storeId)} AND l.archived_at IS NULL ORDER BY l.created_at, l.id LIMIT 100`.execute(tx);
      return r.rows.map(locationOf);
    },

    async insertLocation(id, f, at) {
      await sql`
        INSERT INTO pickup_locations (store_id, id, name_ar, name_en, address, phone, active, created_at, updated_at)
        VALUES (${storeId}, ${id}::uuid, ${f.nameAr}, ${f.nameEn}, ${f.address}, ${f.phone}, ${f.active}, ${at}::timestamptz, ${at}::timestamptz)`.execute(tx);
      await writeHours(id, f.hours);
    },

    async updateLocation(id, f, at) {
      const r = await sql`
        UPDATE pickup_locations SET name_ar = ${f.nameAr}, name_en = ${f.nameEn}, address = ${f.address}, phone = ${f.phone}, active = ${f.active}, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND id = ${id}::uuid AND archived_at IS NULL RETURNING id`.execute(tx);
      if (r.rows.length === 0) return false;
      await writeHours(id, f.hours);
      return true;
    },

    async archiveLocation(id, at) {
      const r = await sql`UPDATE pickup_locations SET active = false, archived_at = ${at}::timestamptz, updated_at = ${at}::timestamptz WHERE store_id = ${storeId} AND id = ${id}::uuid AND archived_at IS NULL RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async listSlots(fromDate, limit) {
      const r = await sql<Parameters<typeof slotOf>[0]>`
        SELECT ${SLOT_COLUMNS} FROM delivery_slots WHERE store_id = ${storeId} AND slot_date >= ${fromDate}::date ORDER BY slot_date, starts, id LIMIT ${limit}`.execute(tx);
      return r.rows.map(slotOf);
    },

    // False when the same window already exists for the same place and day.
    async insertSlot(id, f, at) {
      const r = await sql`
        INSERT INTO delivery_slots (store_id, id, kind, location_id, slot_date, starts, ends, capacity, active, created_at)
        VALUES (${storeId}, ${id}::uuid, ${f.kind}, ${f.locationId}::uuid, ${f.date}::date, ${f.starts}::time, ${f.ends}::time, ${f.capacity}, ${f.active}, ${at}::timestamptz)
        ON CONFLICT DO NOTHING RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    // The capacity may not go below what is booked (the table's check refuses it, and the use case reads that as a conflict).
    async updateSlot(id, patch) {
      const r = await sql`
        UPDATE delivery_slots SET capacity = coalesce(${patch.capacity ?? null}::integer, capacity), active = coalesce(${patch.active ?? null}::boolean, active)
         WHERE store_id = ${storeId} AND id = ${id}::uuid RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async zoneExists(id) {
      const r = await sql`SELECT 1 FROM delivery_zones WHERE store_id = ${storeId} AND id = ${id}::uuid AND archived_at IS NULL`.execute(tx);
      return r.rows.length > 0;
    },
  };
}
