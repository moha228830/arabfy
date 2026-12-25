// Shared set-up for the ledger tests: the orders rig, a collected order in one call, and the rows of the ledger as the
// database holds them (read as a superuser, so the tests see what the use cases really wrote).
import { ledgerSums, type LedgerKind, type LedgerSums } from '../../src/modules/orders/domain/ledger.ts';
import { closeRig, createOrdersRig, drive, makeVariant, place, type OrdersRig } from '../orders/kit.ts';

export { closeRig, createOrdersRig, drive, makeVariant, place };
export type { OrdersRig };

export interface LedgerRow {
  readonly kind: string;
  readonly amount_minor: string;
  readonly provider: string;
  readonly provider_ref: string | null;
  readonly idempotency_key: string;
  readonly refund_id: string | null;
  readonly actor_kind: string;
  readonly at: Date;
}

export async function ledgerOf(rig: OrdersRig, orderId: string): Promise<LedgerRow[]> {
  const r = await rig.admin.query<LedgerRow>(
    `SELECT kind, amount_minor::text AS amount_minor, provider, provider_ref, idempotency_key, refund_id, actor_kind, at
       FROM payment_transactions WHERE order_id = $1 ORDER BY at, kind, idempotency_key`,
    [orderId],
  );
  return r.rows;
}

export async function auditOf(rig: OrdersRig, orderId: string): Promise<{ action: string; actor_kind: string | null; details: Record<string, unknown> }[]> {
  const r = await rig.admin.query<{ action: string; actor_kind: string | null; details: Record<string, unknown> }>(
    "SELECT action, actor_kind, details FROM audit_log WHERE entity_id = $1 AND action LIKE 'payment.%' ORDER BY created_at, id",
    [orderId],
  );
  return r.rows;
}

/** A manual-payment order that is confirmed and collected: the money is in. `quantity` units of one variant. */
export async function collectedOrder(rig: OrdersRig, options: { quantity?: number; stock?: number; method?: 'cod' | 'manual'; coupon?: string } = {}): Promise<{ orderId: string; variantId: string }> {
  const variantId = await makeVariant(rig, { stock: options.stock ?? 20 });
  const placed = await place(rig, { variantId, quantity: options.quantity ?? 3, method: options.method ?? 'manual', ...(options.coupon === undefined ? {} : { coupon: options.coupon }) });
  const steps: Parameters<typeof drive>[2] = options.method === 'cod' ? [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }] : [{ action: 'confirm' }, { action: 'collect' }];
  await drive(rig, placed.orderId, steps);
  return { orderId: placed.orderId, variantId };
}

const kindOf = (value: string): LedgerKind => {
  const found = (['capture', 'refund', 'correction'] as const).find((kind) => kind === value);
  if (found === undefined) throw new Error(`unknown ledger kind ${value}`);
  return found;
};

/** The sums of an order's rows, by the code's own function. */
export const sumsOfRows = (rows: readonly LedgerRow[]): LedgerSums => ledgerSums(rows.map((x) => ({ kind: kindOf(x.kind), amountMinor: BigInt(x.amount_minor) })));
