// The block list, and the lookups of the tracking page with their wrong-guess counters.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { OrdersTransaction } from '../application/ports.ts';
import { SHIPMENT_STATUSES } from '../domain/shipments.ts';
import type { TrackingView } from '../domain/types.ts';
import { addonsOf, deliveryOf, fulfilmentStatus, orderStatus, paymentMethod, paymentStatus, pick, type OrderRow } from './rows.ts';

type DeliveryRow = Pick<OrderRow, 'delivery_rate_kind' | 'fulfilment_mode' | 'delivery_method_name_ar' | 'delivery_method_name_en' | 'pickup_location_id' | 'pickup_name_ar' | 'pickup_name_en' | 'pickup_address' | 'slot_date' | 'slot_starts' | 'slot_ends'>;

type ShopperMethods = Pick<OrdersTransaction, 'blocked' | 'block' | 'unblock' | 'track' | 'eraseShopper'>;

interface BlockRow {
  readonly id: string;
  readonly phone: string;
  readonly reason: string;
  readonly created_at: Date;
}

const isId = (value: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
const entryOf = (row: BlockRow) => ({ id: row.id, phone: row.phone, reason: row.reason, createdAt: row.created_at });

export function shopperMethods(tx: Tx, storeId: string, who: { readonly kind: string; readonly id: string }, at: Date): ShopperMethods {

  return {
    async blocked() {
      const r = await sql<BlockRow>`SELECT id, phone, reason, created_at FROM order_blocklist WHERE store_id = ${storeId} ORDER BY created_at, id`.execute(tx);
      return r.rows.map(entryOf);
    },

    async block(input) {
      const r = await sql<BlockRow>`
        INSERT INTO order_blocklist (store_id, id, phone, reason, created_by_kind, created_by_id, created_at)
        VALUES (${storeId}, ${input.id}, ${input.phone}, ${input.reason}, ${who.kind}, ${who.id}, ${at}::timestamptz)
        RETURNING id, phone, reason, created_at`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) throw new Error('the block was not written');
      return entryOf(row);
    },

    async eraseShopper(input) {
      // The function of migration 0026 is the only door to those columns; it counts the orders it reached.
      const r = await sql<{ erased: number }>`SELECT erase_shopper(${storeId}::uuid, ${input.phone}) AS erased`.execute(tx);
      const erased = r.rows[0]?.erased ?? 0;
      // The line holds the count and who asked: never the number, never a name.
      await sql`
        INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, details, created_at)
        VALUES (${storeId}, ${input.auditId}, ${isId(input.who.id) ? input.who.id : null}, ${input.who.kind}, 'customer.erased', 'customer',
                ${JSON.stringify({ orders: erased })}::jsonb, ${at}::timestamptz)`.execute(tx);
      return erased;
    },

    async unblock(id) {
      const r = await sql`DELETE FROM order_blocklist WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      return r.numAffectedRows === 1n;
    },

    async track(query, ip, limit) {
      const subjects = ['number' in query ? `number:${query.number}` : '', `ip:${ip}`].filter((s) => s !== '');
      // Old counts are dropped as we go; a source that guessed too often is refused, whatever it asks next.
      await sql`DELETE FROM order_tracking_failures WHERE store_id = ${storeId} AND at < ${at}::timestamptz - ${limit.windowMs * 4} * interval '1 millisecond'`.execute(tx);
      const since = new Date(at.getTime() - limit.windowMs);
      for (const subject of subjects) {
        const r = await sql<{ n: string }>`SELECT count(*) AS n FROM order_tracking_failures WHERE store_id = ${storeId} AND subject = ${subject} AND at > ${since}::timestamptz`.execute(tx);
        if (Number(r.rows[0]?.n ?? 0) >= limit.misses) return { kind: 'limited' };
      }
      const found = await sql<{ id: string; number: string; status: string; fulfilment_status: string; payment_status: string; payment_method: string; currency: string; total_minor: string; tax_registered: boolean; tax_rate: string; tax_inclusive: boolean; tax_minor: string; zone_id: string | null; zone_name_ar: string; zone_name_en: string; created_at: Date; courier_name: string; courier_tracking: string } & DeliveryRow>`
        SELECT id, number::text AS number, status, fulfilment_status, payment_status, payment_method, currency, total_minor::text AS total_minor, tax_registered, tax_rate, tax_inclusive, tax_minor::text AS tax_minor, zone_id, zone_name_ar, zone_name_en, created_at, courier_name, courier_tracking,
               delivery_method_name_ar, delivery_method_name_en, delivery_rate_kind, fulfilment_mode, pickup_location_id, pickup_name_ar, pickup_name_en, pickup_address,
               to_char(slot_date, 'YYYY-MM-DD') AS slot_date, to_char(slot_starts, 'HH24:MI') AS slot_starts, to_char(slot_ends, 'HH24:MI') AS slot_ends
          FROM orders WHERE store_id = ${storeId}
           AND ${'token' in query ? sql`tracking_token = ${query.token}` : sql`number = ${query.number} AND phone = ${query.phone}`}`.execute(tx);
      const row = found.rows[0];
      if (row === undefined) {
        for (const subject of subjects) await sql`INSERT INTO order_tracking_failures (store_id, subject, at) VALUES (${storeId}, ${subject}, ${at}::timestamptz)`.execute(tx);
        return { kind: 'miss' };
      }
      const lines = await sql<{ title_ar: string; title_en: string; variant_title_ar: string; variant_title_en: string; quantity: number; unit_price_minor: string; addons: unknown; note: string }>`
        SELECT title_ar, title_en, variant_title_ar, variant_title_en, quantity, unit_price_minor::text AS unit_price_minor, addons, note
          FROM order_lines WHERE store_id = ${storeId} AND order_id = ${row.id}::uuid ORDER BY position`.execute(tx);
      const parcels = await sql<{ id: string; number: number; status: string; courier_name: string; courier_tracking: string }>`
        SELECT id, number, status, courier_name, courier_tracking FROM shipments
         WHERE store_id = ${storeId} AND order_id = ${row.id}::uuid AND status <> 'cancelled' AND redraft_id IS NULL ORDER BY number`.execute(tx);
      const parcelLines = await sql<{ shipment_id: string; title_ar: string; title_en: string; variant_title_ar: string; variant_title_en: string; quantity: number }>`
        SELECT sl.shipment_id, l.title_ar, l.title_en, l.variant_title_ar, l.variant_title_en, sl.quantity
          FROM shipment_lines sl JOIN order_lines l ON l.store_id = sl.store_id AND l.id = sl.order_line_id
         WHERE sl.store_id = ${storeId} AND sl.shipment_id IN (SELECT id FROM shipments WHERE store_id = ${storeId} AND order_id = ${row.id}::uuid)
         ORDER BY l.position`.execute(tx);
      const view: TrackingView = {
        number: Number(row.number),
        status: orderStatus(row.status),
        fulfilmentStatus: fulfilmentStatus(row.fulfilment_status),
        paymentStatus: paymentStatus(row.payment_status),
        paymentMethod: paymentMethod(row.payment_method),
        currency: row.currency,
        totalMinor: row.total_minor,
        ...(row.tax_registered ? { tax: { rate: row.tax_rate, inclusive: row.tax_inclusive, taxMinor: row.tax_minor } } : {}),
        zoneId: row.zone_id,
        zoneName: { ar: row.zone_name_ar, en: row.zone_name_en },
        createdAt: row.created_at,
        courierName: row.courier_name,
        trackingNumber: row.courier_tracking,
        delivery: deliveryOf(row),
        shipments: parcels.rows.map((p) => ({
          number: p.number,
          status: pick(SHIPMENT_STATUSES, p.status, 'shipment status'),
          courierName: p.courier_name,
          trackingNumber: p.courier_tracking,
          lines: parcelLines.rows.filter((l) => l.shipment_id === p.id).map((l) => ({ titleAr: l.title_ar, titleEn: l.title_en, variantTitleAr: l.variant_title_ar, variantTitleEn: l.variant_title_en, quantity: l.quantity })),
        })),
        lines: lines.rows.map((l) => {
          const addons = addonsOf(l.addons);
          return { titleAr: l.title_ar, titleEn: l.title_en, variantTitleAr: l.variant_title_ar, variantTitleEn: l.variant_title_en, quantity: l.quantity, unitPriceMinor: l.unit_price_minor, ...(addons.length === 0 ? {} : { addons }), ...(l.note === '' ? {} : { note: l.note }) };
        }),
      };
      return { kind: 'found', view };
    },
  };
}
