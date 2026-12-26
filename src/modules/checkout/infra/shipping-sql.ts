// The statements of shipping on the checkout side (spec 18.7): what pricing a delivery reads, and the one conditional update that
// takes a place in a slot. They run on the transaction they are given (the order's, or the merchant's), scoped to one store by
// row level security.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { RateBand } from '../domain/rates.ts';
import type { MethodRecord, PickupRecord, ShippingReads, SlotHold, SlotRecord } from '../application/shipping-ports.ts';

interface MethodRow {
  readonly id: string;
  readonly zone_id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly kind: 'fixed' | 'weight' | 'value';
  readonly fee_amount: string | null;
  readonly free_threshold: string | null;
  readonly active: boolean;
  readonly position: number;
}

interface BandRow {
  readonly method_id: string;
  readonly up_to: string | null;
  readonly fee_amount: string;
}

export interface LocationRow {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly address: string;
  readonly phone: string;
  readonly active: boolean;
  readonly archived_at: Date | null;
  readonly hours: readonly { readonly weekday: number; readonly opens: string; readonly closes: string }[];
}

interface SlotRow {
  readonly id: string;
  readonly kind: 'delivery' | 'pickup';
  readonly location_id: string | null;
  readonly slot_date: string;
  readonly starts: string;
  readonly ends: string;
  readonly capacity: number;
  readonly booked: number;
  readonly active: boolean;
}

export const METHOD_COLUMNS = sql.raw('id, zone_id, name_ar, name_en, kind, fee_amount::text AS fee_amount, free_threshold::text AS free_threshold, active, position');
export const LOCATION_SELECT = (storeId: string) => sql`
  SELECT l.id, l.name_ar, l.name_en, l.address, l.phone, l.active, l.archived_at,
         coalesce((SELECT json_agg(json_build_object('weekday', h.weekday, 'opens', to_char(h.opens, 'HH24:MI'), 'closes', to_char(h.closes, 'HH24:MI')) ORDER BY h.weekday)
                     FROM pickup_hours h WHERE h.store_id = l.store_id AND h.location_id = l.id), '[]'::json) AS hours
    FROM pickup_locations l WHERE l.store_id = ${storeId}`;
export const SLOT_COLUMNS = sql.raw(`id, kind, location_id, to_char(slot_date, 'YYYY-MM-DD') AS slot_date, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends, capacity, booked, active`);

export function methodsOf(rows: readonly MethodRow[], bands: readonly BandRow[]): readonly MethodRecord[] {
  return rows.map((row) => ({
    id: row.id,
    zoneId: row.zone_id,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    kind: row.kind,
    feeMinor: row.fee_amount === null ? null : BigInt(row.fee_amount),
    freeThresholdMinor: row.free_threshold === null ? null : BigInt(row.free_threshold),
    active: row.active,
    position: row.position,
    bands: bands.filter((b) => b.method_id === row.id).map((b): RateBand => ({ upToMinor: b.up_to === null ? null : BigInt(b.up_to), feeMinor: BigInt(b.fee_amount) })),
  }));
}

export function locationOf(row: LocationRow): PickupRecord {
  return { id: row.id, nameAr: row.name_ar, nameEn: row.name_en, address: row.address, phone: row.phone, active: row.active, archived: row.archived_at !== null, hours: row.hours };
}

export function slotOf(row: SlotRow): SlotRecord {
  return { id: row.id, kind: row.kind, locationId: row.location_id, date: row.slot_date, starts: row.starts, ends: row.ends, capacity: row.capacity, booked: row.booked, active: row.active };
}

export async function readMethods(tx: Tx, storeId: string, zoneId: string, onlyActive: boolean): Promise<readonly MethodRecord[]> {
  const rows = await sql<MethodRow>`
    SELECT ${METHOD_COLUMNS} FROM delivery_methods
     WHERE store_id = ${storeId} AND zone_id = ${zoneId}::uuid AND archived_at IS NULL ${onlyActive ? sql`AND active` : sql``}
     ORDER BY position, created_at, id LIMIT 50`.execute(tx);
  if (rows.rows.length === 0) return [];
  const bands = await sql<BandRow>`
    SELECT method_id, up_to::text AS up_to, fee_amount::text AS fee_amount FROM delivery_method_bands
     WHERE store_id = ${storeId} AND method_id = ANY (${rows.rows.map((r) => r.id)}::uuid[]) ORDER BY method_id, position`.execute(tx);
  return methodsOf(rows.rows, bands.rows);
}

export function shippingReads(tx: Tx, storeId: string): ShippingReads {
  return {
    async zoneAreas() {
      const r = await sql<{ zone_id: string; country: string; region: string; city: string }>`
        SELECT a.zone_id, a.country, a.region, a.city FROM delivery_zone_areas a
          JOIN delivery_zones z ON z.store_id = a.store_id AND z.id = a.zone_id AND z.active AND z.archived_at IS NULL
         WHERE a.store_id = ${storeId} LIMIT 2000`.execute(tx);
      return r.rows.map((a) => ({ zoneId: a.zone_id, country: a.country, region: a.region, city: a.city }));
    },

    methodsOfZone: (zoneId) => readMethods(tx, storeId, zoneId, true),

    async pickupLocation(id) {
      const r = await sql<LocationRow>`${LOCATION_SELECT(storeId)} AND l.id = ${id}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : locationOf(row);
    },

    async pickupLocations() {
      const r = await sql<LocationRow>`${LOCATION_SELECT(storeId)} AND l.active AND l.archived_at IS NULL ORDER BY l.created_at, l.id LIMIT 100`.execute(tx);
      return r.rows.map(locationOf);
    },

    async slot(id) {
      const r = await sql<SlotRow>`SELECT ${SLOT_COLUMNS} FROM delivery_slots WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : slotOf(row);
    },

    async openSlots(kind, locationId, fromDate, limit) {
      const r = await sql<SlotRow>`
        SELECT ${SLOT_COLUMNS} FROM delivery_slots
         WHERE store_id = ${storeId} AND kind = ${kind} AND active AND booked < capacity AND slot_date >= ${fromDate}::date
           AND location_id IS NOT DISTINCT FROM ${locationId}::uuid
         ORDER BY slot_date, starts, id LIMIT ${limit}`.execute(tx);
      return r.rows.map(slotOf);
    },
  };
}

export function slotHold(tx: Tx, storeId: string): SlotHold {
  return {
    // One conditional update decides: the slot is taken only while it has room, and nothing is read first. The CHECK of the table
    // (booked <= capacity) is the same rule for any other writer.
    async bookSlot(input) {
      const taken = await sql`
        UPDATE delivery_slots SET booked = booked + 1
         WHERE store_id = ${storeId} AND id = ${input.slotId}::uuid AND active AND booked < capacity
        RETURNING id`.execute(tx);
      if (taken.rows.length === 0) return false;
      await sql`INSERT INTO slot_bookings (store_id, order_id, slot_id, booked_at) VALUES (${storeId}, ${input.orderId}::uuid, ${input.slotId}::uuid, ${input.at}::timestamptz)`.execute(tx);
      return true;
    },

    async releaseSlot(orderId, at) {
      const freed = await sql<{ slot_id: string }>`
        UPDATE slot_bookings SET released_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid AND released_at IS NULL RETURNING slot_id`.execute(tx);
      const row = freed.rows[0];
      if (row === undefined) return false;
      await sql`UPDATE delivery_slots SET booked = booked - 1 WHERE store_id = ${storeId} AND id = ${row.slot_id}::uuid AND booked > 0`.execute(tx);
      return true;
    },
  };
}
