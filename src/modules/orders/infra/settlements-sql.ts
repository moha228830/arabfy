// The carrier settlements (spec 18.7.1) on Postgres: the parcels a carrier owes cash for, and the payments recorded. The rules that a
// settlement never exceeds what was collected and that a parcel is settled once are the database's (migration 0121).
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { appendEvent } from '../../../kernel/events/append.ts';
import { COD_METHOD } from '../domain/payment-methods.ts';
import type { SettlementStore } from '../application/settlement-ports.ts';

export function settlementMethods(tx: Tx, storeId: string, at: Date): SettlementStore {
  return {
    async settlementCandidates(carrierApp) {
      const rows = await sql<{ id: string; order_id: string; number: string; carrier_app: string; waybill: string; currency: string }>`
        SELECT s.id, s.order_id, o.number::text AS number, s.carrier_app, s.waybill, o.currency
          FROM shipments s JOIN orders o ON o.store_id = s.store_id AND o.id = s.order_id
         WHERE s.store_id = ${storeId} AND s.carrier_app <> '' AND s.cash_collected AND s.status = 'delivered' AND o.payment_method = ${COD_METHOD}
           AND (${carrierApp ?? null}::text IS NULL OR s.carrier_app = ${carrierApp ?? null}::text)
           AND NOT EXISTS (SELECT 1 FROM carrier_settlement_parcels p WHERE p.store_id = s.store_id AND p.shipment_id = s.id)
         ORDER BY s.carrier_app, o.number, s.number LIMIT 1000`.execute(tx);
      return rows.rows.map((r) => ({ shipmentId: r.id, orderId: r.order_id, orderNumber: Number(r.number), waybill: r.waybill, carrierApp: r.carrier_app, currency: r.currency }));
    },

    async settlementsRecorded() {
      const rows = await sql<{ id: string; carrier_app: string; amount_minor: string; currency: string; settled_on: string; reference: string; created_at: Date; parcels: string }>`
        SELECT c.id, c.carrier_app, c.amount_minor::text AS amount_minor, c.currency, to_char(c.settled_on, 'YYYY-MM-DD') AS settled_on, c.reference, c.created_at,
               (SELECT count(*)::text FROM carrier_settlement_parcels p WHERE p.store_id = c.store_id AND p.settlement_id = c.id) AS parcels
          FROM carrier_settlements c WHERE c.store_id = ${storeId} ORDER BY c.settled_on DESC, c.created_at DESC, c.id LIMIT 200`.execute(tx);
      return rows.rows.map((r) => ({ id: r.id, carrierApp: r.carrier_app, amountMinor: r.amount_minor, currency: r.currency, settledOn: r.settled_on, reference: r.reference, parcelCount: Number(r.parcels), createdAt: r.created_at }));
    },

    async insertSettlement(settlement) {
      await sql`
        INSERT INTO carrier_settlements (store_id, id, carrier_app, amount_minor, currency, settled_on, reference, recorded_by, created_at)
        VALUES (${storeId}, ${settlement.id}::uuid, ${settlement.carrierApp}, ${settlement.amountMinor.toString()}::bigint, ${settlement.currency}, ${settlement.settledOn}::date, ${settlement.reference}, ${settlement.recordedBy}, ${at}::timestamptz)`.execute(tx);
      for (const parcel of settlement.parcels) {
        await sql`
          INSERT INTO carrier_settlement_parcels (store_id, settlement_id, shipment_id, collected_minor)
          VALUES (${storeId}, ${settlement.id}::uuid, ${parcel.shipmentId}::uuid, ${parcel.collectedMinor.toString()}::bigint)`.execute(tx);
      }
      await appendEvent(tx, { type: 'settlement.recorded', entityType: 'settlement', entityId: settlement.id, entityVersion: 1, payload: { itemIds: settlement.parcels.slice(0, 100).map((p) => p.shipmentId) } }, { now: () => at });
    },
  };
}
