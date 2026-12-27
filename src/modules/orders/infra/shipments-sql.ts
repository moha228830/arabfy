// The shipments of an order (spec 18.7). A move is ONE update that names the action; the trigger of migration 0103 finds the row
// of the table of shipment moves that fits and refuses anything else. The lines move only while the shipment is a draft.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { appendEvent } from '../../../kernel/events/append.ts';
import type { ShipmentStore } from '../application/shipment-ports.ts';
import { COD_METHOD } from '../domain/payment-methods.ts';
import { SHIPMENT_STATUSES, SHIPPED, shareOfTotal } from '../domain/shipments.ts';
import { pick } from './rows.ts';
import type { ShipmentView } from '../domain/types.ts';

interface ShipmentRow {
  readonly id: string;
  readonly number: number;
  readonly status: string;
  readonly attempts: number;
  readonly cash_collected: boolean;
  readonly courier_name: string;
  readonly courier_tracking: string;
  readonly carrier_app: string;
  readonly waybill: string;
  readonly label_url: string;
}

interface LineRow {
  readonly shipment_id: string;
  readonly order_line_id: string;
  readonly quantity: number;
  readonly unit_price_minor: string;
  readonly position: number;
}

/** The shipments of one order, with their lines and what each parcel collects on delivery; the rows are locked when asked. */
export async function readShipments(tx: Tx, storeId: string, orderId: string, lock: boolean): Promise<readonly ShipmentView[]> {
  const shipments = await sql<ShipmentRow>`
    SELECT id, number, status, attempts, cash_collected, courier_name, courier_tracking, carrier_app, waybill, label_url
      FROM shipments WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid ORDER BY number ${lock ? sql`FOR UPDATE` : sql``}`.execute(tx);
  if (shipments.rows.length === 0) return [];
  const lines = await sql<LineRow>`
    SELECT sl.shipment_id, sl.order_line_id, sl.quantity, l.unit_price_minor::text AS unit_price_minor, l.position
      FROM shipment_lines sl JOIN order_lines l ON l.store_id = sl.store_id AND l.id = sl.order_line_id
     WHERE sl.store_id = ${storeId} AND l.order_id = ${orderId}::uuid ORDER BY l.position`.execute(tx);
  const head = await sql<{ payment_method: string; total_minor: string }>`SELECT payment_method, total_minor::text AS total_minor FROM orders WHERE store_id = ${storeId} AND id = ${orderId}::uuid`.execute(tx);
  const order = head.rows[0];
  const open = shipments.rows.filter((s) => s.status !== SHIPPED.cancelled && s.status !== SHIPPED.returned_to_merchant);
  const gross = open.map((s) => lines.rows.filter((l) => l.shipment_id === s.id).reduce((sum, l) => sum + BigInt(l.unit_price_minor) * BigInt(l.quantity), 0n));
  const earliest = open.map((s) => Math.min(...lines.rows.filter((l) => l.shipment_id === s.id).map((l) => l.position)));
  const first = earliest.indexOf(Math.min(...earliest));
  const due =
    order?.payment_method === COD_METHOD && open.length > 0
      ? shareOfTotal(BigInt(order.total_minor), gross.reduce((a, b) => a + b, 0n), gross, first)
      : open.map(() => 0n);
  return shipments.rows.map((s) => {
    const index = open.findIndex((o) => o.id === s.id);
    return {
      id: s.id,
      number: s.number,
      status: pick(SHIPMENT_STATUSES, s.status, 'shipment status'),
      attempts: s.attempts,
      cashCollected: s.cash_collected,
      dueMinor: (index === -1 ? 0n : (due[index] ?? 0n)).toString(),
      courier: { name: s.courier_name, trackingNumber: s.courier_tracking },
      carrierApp: s.carrier_app,
      waybill: s.waybill,
      labelUrl: s.label_url,
      lines: lines.rows.filter((l) => l.shipment_id === s.id).map((l) => ({ orderLineId: l.order_line_id, quantity: l.quantity })),
    };
  });
}

/** A parcel was made or moved, or its carrier written: the reports count it again. */
function announceShipment(tx: Tx, at: Date, shipmentId: string, orderId: string, action: string): Promise<string> {
  return appendEvent(tx, { type: 'shipment.changed', entityType: 'shipment', entityId: shipmentId, entityVersion: 1, payload: { orderId, action } }, { now: () => at });
}

export function shipmentMethods(tx: Tx, storeId: string, at: Date): ShipmentStore {
  let savepoints = 0;
  return {
    shipmentsOf: (orderId) => readShipments(tx, storeId, orderId, true),

    async moveShipment(move) {
      await sql`
        SELECT set_config('app.shipment_action', ${move.action}, true), set_config('app.order_reason', ${move.reason}, true),
               set_config('app.order_actor_kind', ${move.who.kind}, true), set_config('app.order_actor_id', ${move.who.id}, true)`.execute(tx);
      const courier = move.courier;
      const done = await sql<{ order_id: string }>`
        UPDATE shipments SET status = ${move.status}, attempts = ${move.attempts}, cash_collected = ${move.cash},
               courier_name = CASE WHEN ${courier !== null}::boolean THEN ${courier?.name ?? ''} ELSE courier_name END,
               courier_tracking = CASE WHEN ${courier !== null}::boolean THEN ${courier?.trackingNumber ?? ''} ELSE courier_tracking END
         WHERE store_id = ${storeId} AND id = ${move.shipmentId}::uuid RETURNING order_id`.execute(tx);
      await sql`SELECT set_config('app.shipment_action', '', true), set_config('app.order_reason', '', true)`.execute(tx);
      const moved = done.rows[0];
      if (moved === undefined) throw new Error('the shipment to move was not found');
      await announceShipment(tx, at, move.shipmentId, moved.order_id, move.action);
    },

    async insertShipment(input) {
      const next = await sql<{ n: number }>`SELECT coalesce(max(number), 0) + 1 AS n FROM shipments WHERE store_id = ${storeId} AND order_id = ${input.orderId}::uuid`.execute(tx);
      await sql`
        INSERT INTO shipments (store_id, id, order_id, number, created_at, updated_at)
        VALUES (${storeId}, ${input.id}::uuid, ${input.orderId}::uuid, ${next.rows[0]?.n ?? 1}, ${at}::timestamptz, ${at}::timestamptz)`.execute(tx);
      for (const line of input.lines) {
        await sql`INSERT INTO shipment_lines (store_id, shipment_id, order_line_id, quantity) VALUES (${storeId}, ${input.id}::uuid, ${line.orderLineId}::uuid, ${line.quantity})`.execute(tx);
      }
      await announceShipment(tx, at, input.id, input.orderId, 'created');
    },

    async setRedraft(shipmentId, redraftId) {
      await sql`UPDATE shipments SET redraft_id = ${redraftId}::uuid WHERE store_id = ${storeId} AND id = ${shipmentId}::uuid AND redraft_id IS NULL`.execute(tx);
    },

    async setShipmentLine(shipmentId, orderLineId, quantity) {
      if (quantity === 0) {
        await sql`DELETE FROM shipment_lines WHERE store_id = ${storeId} AND shipment_id = ${shipmentId}::uuid AND order_line_id = ${orderLineId}::uuid`.execute(tx);
        return;
      }
      await sql`
        INSERT INTO shipment_lines (store_id, shipment_id, order_line_id, quantity) VALUES (${storeId}, ${shipmentId}::uuid, ${orderLineId}::uuid, ${quantity})
        ON CONFLICT (store_id, shipment_id, order_line_id) DO UPDATE SET quantity = EXCLUDED.quantity`.execute(tx);
    },

    async saveCarrier(shipmentId, facts) {
      // The waybill's age counts from the moment this waybill was made: completing the same waybill later does not renew it.
      await sql`
        UPDATE shipments SET carrier_app = ${facts.carrierApp}, waybill = ${facts.waybill}, label_url = ${facts.labelUrl},
               courier_name = ${facts.courierName}, courier_tracking = ${facts.trackingNumber},
               carrier_waybill_at = CASE WHEN ${facts.waybill} = '' THEN NULL WHEN waybill = ${facts.waybill} THEN coalesce(carrier_waybill_at, ${at}::timestamptz) ELSE ${at}::timestamptz END,
               carrier_polled_at = CASE WHEN waybill = ${facts.waybill} THEN carrier_polled_at ELSE NULL END
         WHERE store_id = ${storeId} AND id = ${shipmentId}::uuid`.execute(tx);
      const parcel = await sql<{ order_id: string }>`SELECT order_id FROM shipments WHERE store_id = ${storeId} AND id = ${shipmentId}::uuid`.execute(tx);
      const owner = parcel.rows[0]?.order_id;
      if (owner !== undefined) await announceShipment(tx, at, shipmentId, owner, 'carrier');
    },

    async claimCarrierPoll(shipmentId, everyMs) {
      const done = await sql`
        UPDATE shipments SET carrier_polled_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND id = ${shipmentId}::uuid AND waybill <> ''
           AND status IN ('unfulfilled', 'preparing', 'out_for_delivery', 'delivery_failed')
           AND (carrier_polled_at IS NULL OR carrier_polled_at <= ${at}::timestamptz - make_interval(secs => ${everyMs / 1000}::double precision))`.execute(tx);
      return done.numAffectedRows === 1n;
    },

    async shipmentByWaybill(carrierApp, waybill) {
      const r = await sql<{ order_id: string; id: string }>`
        SELECT order_id, id FROM shipments WHERE store_id = ${storeId} AND carrier_app = ${carrierApp} AND waybill = ${waybill} LIMIT 1`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { orderId: row.order_id, shipmentId: row.id };
    },

    async openCarrierParcels(carrierApp) {
      const r = await sql<{ n: string }>`
        SELECT count(*)::text AS n FROM shipments WHERE store_id = ${storeId} AND carrier_app = ${carrierApp} AND status IN ('unfulfilled', 'preparing', 'out_for_delivery', 'delivery_failed')`.execute(tx);
      return Number(r.rows[0]?.n ?? 0);
    },

    async carrierEvent(carrierApp, eventId) {
      const r = await sql<{ outcome: 'applied' | 'ignored' | 'refused' }>`SELECT outcome FROM shipment_carrier_events WHERE store_id = ${storeId} AND carrier_app = ${carrierApp} AND event_id = ${eventId}`.execute(tx);
      return r.rows[0]?.outcome;
    },

    async recordCarrierEvent(row) {
      await sql`
        INSERT INTO shipment_carrier_events (store_id, carrier_app, event_id, shipment_id, fact, outcome, detail, at)
        VALUES (${storeId}, ${row.carrierApp}, ${row.eventId}, ${row.shipmentId}::uuid, ${row.fact}, ${row.outcome}, ${row.detail}, ${at}::timestamptz)
        ON CONFLICT (store_id, carrier_app, event_id) DO NOTHING`.execute(tx);
    },

    async attempt(fn) {
      savepoints += 1;
      const name = sql.raw(`attempt_${String(savepoints)}`);
      await sql`SAVEPOINT ${name}`.execute(tx);
      try {
        const done = await fn();
        await sql`RELEASE SAVEPOINT ${name}`.execute(tx);
        return done;
      } catch (error) {
        await sql`ROLLBACK TO SAVEPOINT ${name}`.execute(tx);
        throw error;
      }
    },
  };
}
