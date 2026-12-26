// The ledger's rows and the partial refunds, on the order's transaction. The rules are the database's (migrations 0060,
// 0064, 0065); this says which statement to run. One audit line goes with every ledger row, in the same transaction.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { OrderRefunds, PaymentLedger } from '../application/ledger-ports.ts';
import type { LedgerKind } from '../domain/ledger.ts';
import type { LedgerEntryView, RefundLineView, RefundView } from '../domain/refunds.ts';
import { paymentMethod, pick } from './rows.ts';

type LedgerMethods = PaymentLedger & OrderRefunds;

const ISO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** The kinds of actor the audit log knows; any other (the system's own jobs) is the worker. */
const AUDIT_KINDS = ['owner', 'staff', 'ai_job', 'platform_admin', 'app', 'account', 'worker'];

interface EntryRow {
  readonly id: string;
  readonly kind: string;
  readonly amount_minor: string;
  readonly currency: string;
  readonly provider: string;
  readonly provider_ref: string | null;
  readonly refund_id: string | null;
  readonly actor_kind: string;
  readonly actor_id: string;
  readonly at: Date;
}

interface RefundRow {
  readonly id: string;
  readonly amount_minor: string;
  readonly shipping_minor: string;
  readonly reason: string;
  readonly actor_kind: string;
  readonly actor_id: string;
  readonly at: Date;
}

interface RefundLineRow {
  readonly refund_id: string;
  readonly line_id: string;
  readonly quantity: number;
  readonly amount_minor: string;
  readonly restock: boolean;
}

export function ledgerMethods(tx: Tx, storeId: string, at: Date): LedgerMethods {
  return {
    async appendLedger(row, who) {
      const written = await sql<{ id: string }>`
        INSERT INTO payment_transactions (store_id, id, order_id, kind, amount_minor, currency, provider, provider_ref, idempotency_key, refund_id, actor_kind, actor_id, at)
        VALUES (${storeId}, ${row.id}::uuid, ${row.orderId}::uuid, ${row.kind}, ${row.amountMinor.toString()}::bigint, ${row.currency}, ${row.provider}, ${row.providerRef},
                ${row.idempotencyKey}, ${row.refundId}::uuid, ${who.kind}, ${who.id}, ${at}::timestamptz)
        ON CONFLICT (store_id, provider, idempotency_key) DO NOTHING
        RETURNING id`.execute(tx);
      if (written.rows.length === 0) return false;
      const actorKind = AUDIT_KINDS.includes(who.kind) ? who.kind : 'worker';
      const details = JSON.stringify({ ledgerId: row.id, kind: row.kind, amountMinor: row.amountMinor.toString(), currency: row.currency, provider: row.provider, refundId: row.refundId });
      await sql`
        INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, entity_id, details, created_at)
        VALUES (${storeId}, gen_random_uuid(), ${ISO_ID.test(who.id) ? who.id : null}::uuid, ${actorKind}, ${`payment.${row.kind}`}, 'order', ${row.orderId}::uuid, ${details}::jsonb, ${at}::timestamptz)`.execute(tx);
      return true;
    },

    async ledgerEntries(orderId) {
      const r = await sql<EntryRow>`
        SELECT id, kind, amount_minor::text AS amount_minor, currency, provider, provider_ref, refund_id, actor_kind, actor_id, at
          FROM payment_transactions WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid ORDER BY at, id`.execute(tx);
      return r.rows.map(
        (e): LedgerEntryView => ({
          id: e.id,
          kind: pick<LedgerKind>(['capture', 'refund', 'correction'], e.kind, 'ledger kind'),
          amountMinor: e.amount_minor,
          currency: e.currency,
          provider: paymentMethod(e.provider),
          providerRef: e.provider_ref,
          refundId: e.refund_id,
          actor: { kind: e.actor_kind, id: e.actor_id },
          at: e.at,
        }),
      );
    },

    async ledgerKeyOrder(provider, key) {
      const r = await sql<{ order_id: string }>`
        SELECT order_id FROM payment_transactions WHERE store_id = ${storeId} AND provider = ${provider} AND idempotency_key = ${key}`.execute(tx);
      return r.rows[0]?.order_id;
    },

    async addRefund(refund, who) {
      await sql`
        INSERT INTO order_refunds (store_id, id, order_id, amount_minor, shipping_minor, reason, actor_kind, actor_id, at, return_id)
        VALUES (${storeId}, ${refund.id}::uuid, ${refund.orderId}::uuid, ${refund.amountMinor.toString()}::bigint, ${refund.shippingMinor.toString()}::bigint, ${refund.reason},
                ${who.kind}, ${who.id}, ${at}::timestamptz, ${refund.returnId ?? null}::uuid)`.execute(tx);
      for (const line of refund.lines) {
        await sql`
          INSERT INTO order_refund_lines (store_id, refund_id, line_id, quantity, amount_minor, restock)
          VALUES (${storeId}, ${refund.id}::uuid, ${line.lineId}::uuid, ${line.quantity}, ${line.amountMinor}::bigint, ${line.restock})`.execute(tx);
      }
    },

    async refundsOf(orderId) {
      const refunds = await sql<RefundRow>`
        SELECT id, amount_minor::text AS amount_minor, shipping_minor::text AS shipping_minor, reason, actor_kind, actor_id, at
          FROM order_refunds WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid ORDER BY at, id`.execute(tx);
      if (refunds.rows.length === 0) return [];
      const lines = await sql<RefundLineRow>`
        SELECT l.refund_id, l.line_id, l.quantity, l.amount_minor::text AS amount_minor, l.restock
          FROM order_refund_lines l JOIN order_refunds r ON r.store_id = l.store_id AND r.id = l.refund_id
         WHERE l.store_id = ${storeId} AND r.order_id = ${orderId}::uuid ORDER BY l.refund_id, l.line_id`.execute(tx);
      return refunds.rows.map(
        (r): RefundView => ({
          id: r.id,
          amountMinor: r.amount_minor,
          shippingMinor: r.shipping_minor,
          reason: r.reason,
          actor: { kind: r.actor_kind, id: r.actor_id },
          at: r.at,
          lines: lines.rows.filter((l) => l.refund_id === r.id).map((l): RefundLineView => ({ lineId: l.line_id, quantity: l.quantity, amountMinor: l.amount_minor, restock: l.restock })),
        }),
      );
    },

    async restockLine(input, who) {
      await sql`SELECT stock_restock(${input.orderId}::uuid, ${input.variantId}::uuid, ${input.quantity}::integer, ${input.refundId}::uuid, ${who.kind}, ${who.id}, ${at}::timestamptz)`.execute(tx);
    },
  };
}
