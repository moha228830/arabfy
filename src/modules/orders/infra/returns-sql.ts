// Returns on Postgres (spec 18.7). The rules (the forward-only status, the quantities, the net amounts) are the database's, in 0106.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { appendEvent } from '../../../kernel/events/append.ts';
import type { ReturnStore } from '../application/return-ports.ts';
import { DISPOSITIONS, RETURN_STATUSES, type ReturnLineView } from '../domain/returns.ts';
import { pick } from './rows.ts';

interface ReturnRow {
  readonly id: string;
  readonly number: number;
  readonly status: string;
  readonly reason: string;
  readonly decision_note: string;
  readonly refund_shipping_minor: string;
  readonly refund_id: string | null;
  readonly refunded_minor: string;
  readonly requested_by_kind: string;
  readonly requested_by_id: string;
  readonly requested_at: Date;
  readonly decided_at: Date | null;
  readonly received_at: Date | null;
}

interface LineRow {
  readonly return_id: string;
  readonly order_line_id: string;
  readonly quantity: number;
  readonly received_quantity: number | null;
  readonly disposition: string | null;
  readonly refund_minor: string;
}

export function returnMethods(tx: Tx, storeId: string, at: Date): ReturnStore {
  return {
    async returnsOf(orderId) {
      const returns = await sql<ReturnRow>`
        SELECT id, number, status, reason, decision_note, refund_shipping_minor::text AS refund_shipping_minor, refund_id, refunded_minor::text AS refunded_minor,
               requested_by_kind, requested_by_id, requested_at, decided_at, received_at
          FROM returns WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid ORDER BY number`.execute(tx);
      if (returns.rows.length === 0) return [];
      const lines = await sql<LineRow>`
        SELECT rl.return_id, rl.order_line_id, rl.quantity, rl.received_quantity, rl.disposition, rl.refund_minor::text AS refund_minor
          FROM return_lines rl JOIN returns r ON r.store_id = rl.store_id AND r.id = rl.return_id
         WHERE rl.store_id = ${storeId} AND r.order_id = ${orderId}::uuid ORDER BY rl.order_line_id`.execute(tx);
      return returns.rows.map((r) => ({
        id: r.id,
        number: r.number,
        status: pick(RETURN_STATUSES, r.status, 'return status'),
        reason: r.reason,
        decisionNote: r.decision_note,
        refundShippingMinor: r.refund_shipping_minor,
        refundId: r.refund_id,
        refundedMinor: r.refunded_minor,
        requestedBy: { kind: r.requested_by_kind, id: r.requested_by_id },
        requestedAt: r.requested_at,
        decidedAt: r.decided_at,
        receivedAt: r.received_at,
        lines: lines.rows
          .filter((l) => l.return_id === r.id)
          .map(
            (l): ReturnLineView => ({
              orderLineId: l.order_line_id,
              quantity: l.quantity,
              receivedQuantity: l.received_quantity,
              disposition: l.disposition === null ? null : pick(DISPOSITIONS, l.disposition, 'disposition'),
              refundMinor: l.refund_minor,
            }),
          ),
      }));
    },

    async insertReturn(input, who) {
      const next = await sql<{ n: number }>`SELECT coalesce(max(number), 0) + 1 AS n FROM returns WHERE store_id = ${storeId} AND order_id = ${input.orderId}::uuid`.execute(tx);
      await sql`
        INSERT INTO returns (store_id, id, order_id, number, reason, refund_shipping_minor, requested_by_kind, requested_by_id, requested_at)
        VALUES (${storeId}, ${input.id}::uuid, ${input.orderId}::uuid, ${next.rows[0]?.n ?? 1}, ${input.reason}, ${input.refundShippingMinor.toString()}::bigint, ${who.kind}, ${who.id}, ${at}::timestamptz)`.execute(tx);
      for (const line of input.lines) {
        await sql`INSERT INTO return_lines (store_id, return_id, order_line_id, quantity) VALUES (${storeId}, ${input.id}::uuid, ${line.orderLineId}::uuid, ${line.quantity})`.execute(tx);
      }
    },

    async decideReturn(returnId, decision, note) {
      await sql`UPDATE returns SET status = ${decision}, decision_note = ${note}, decided_at = ${at}::timestamptz WHERE store_id = ${storeId} AND id = ${returnId}::uuid`.execute(tx);
    },

    async receiveReturn(returnId, lines, refund) {
      for (const line of lines) {
        await sql`
          UPDATE return_lines SET received_quantity = ${line.receivedQuantity}, disposition = ${line.disposition}, refund_minor = ${line.refundMinor.toString()}::bigint
           WHERE store_id = ${storeId} AND return_id = ${returnId}::uuid AND order_line_id = ${line.orderLineId}::uuid`.execute(tx);
      }
      await sql`
        UPDATE returns SET status = 'received', received_at = ${at}::timestamptz, refund_id = ${refund?.refundId ?? null}::uuid, refunded_minor = ${(refund?.refundedMinor ?? 0n).toString()}::bigint
         WHERE store_id = ${storeId} AND id = ${returnId}::uuid`.execute(tx);
      const order = await sql<{ order_id: string }>`SELECT order_id FROM returns WHERE store_id = ${storeId} AND id = ${returnId}::uuid`.execute(tx);
      await appendEvent(tx, { type: 'return.completed', entityType: 'return', entityId: returnId, entityVersion: 1, payload: { orderId: order.rows[0]?.order_id ?? null } }, { now: () => at });
    },
  };
}
