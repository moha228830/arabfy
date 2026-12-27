// RPT-3 (spec 18.10): after any sequence of orders, confirmations, deliveries, collections, partial refunds, returns and
// cancellations, delivered in any grouping, the aggregates equal what the raw tables say, and what a rebuild makes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { createMaintenance } from '../../src/modules/reports/index.ts';
import { createPostgresMaintenance } from '../../src/modules/reports/infra/postgres-aggregate.ts';
import { createReportKit, type ReportKit, type TaxShop } from './kit.ts';
import { aggregatesOf } from './snapshot.ts';

let kit: ReportKit;
beforeAll(async () => {
  kit = await createReportKit();
});
afterAll(async () => {
  await kit.close();
});

/** A small seeded generator, so a failure can be run again. */
function random(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % below;
  };
}

async function attempt(step: () => Promise<unknown>): Promise<void> {
  try {
    await step();
  } catch (error) {
    // A step the rules refuse here (refunding more than was paid, moving a finished order) is part of the walk.
    if (!isAppError(error)) throw error;
  }
}

async function walk(shop: TaxShop, seed: number, variants: readonly string[]): Promise<void> {
  const next = random(seed);
  const actor = shop.merchant.actor;
  const orders: string[] = [];
  for (let step = 0; step < 70; step += 1) {
    kit.http.h.clock.advance(next(26) * 3_600_000);
    const choice = next(12);
    const orderId = orders[next(orders.length || 1)];
    if (choice < 3 || orderId === undefined) {
      const lines = [{ variantId: variants[0] ?? '', quantity: 1 + next(3) }];
      if (next(2) === 0) lines.push({ variantId: variants[1] ?? '', quantity: 1 + next(2) });
      await attempt(async () => orders.push((await kit.place(shop, { lines, ...(next(3) === 0 ? { coupon: 'TEN' } : {}) })).orderId));
    } else if (choice < 7) {
      const action = (['confirm', 'ship', 'deliver', 'collect'] as const)[choice - 3] ?? 'confirm';
      await attempt(() => kit.orders.perform(actor, orderId, { action }));
    } else if (choice === 7) {
      await attempt(async () => {
        const order = await kit.orders.getOrder(actor, orderId);
        const line = order.lines[next(order.lines.length)];
        await kit.orders.refundOrder(actor, orderId, { lines: [{ lineId: line?.id ?? '', quantity: 1 }] });
      });
    } else if (choice === 8) {
      await attempt(async () => {
        const order = await kit.orders.getOrder(actor, orderId);
        const lineId = order.lines[0]?.id ?? '';
        const asked = await kit.orders.requestReturn(actor, orderId, { reason: 'walk', lines: [{ lineId, quantity: 1 }] });
        await kit.orders.decideReturn(actor, orderId, asked.id, { approve: true });
        await kit.orders.receiveReturn(actor, orderId, asked.id, { lines: [{ lineId, receivedQuantity: 1, disposition: 'restock' }] });
      });
    } else if (choice === 9) {
      await attempt(() => kit.orders.perform(actor, orderId, { action: next(2) === 0 ? 'cancel' : 'reject', reason: 'walk' }));
    } else if (choice === 10) {
      await attempt(async () => {
        for (const action of ['confirm', 'ship', 'deliver', 'collect'] as const) await attempt(() => kit.orders.perform(actor, orderId, { action }));
        const order = await kit.orders.getOrder(actor, orderId);
        await kit.orders.refundOrder(actor, orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }] });
      });
    } else {
      await kit.dispatcher.runOnce();
    }
  }
}

const SALE = `NOT (o.status IN ('rejected', 'expired', 'cancelled', 'returned')
  AND coalesce((SELECT sum(CASE p.kind WHEN 'capture' THEN p.amount_minor WHEN 'correction' THEN -p.amount_minor ELSE 0 END) FROM payment_transactions p WHERE p.order_id = o.id), 0) = 0)`;

async function raw(shop: TaxShop): Promise<Record<string, string>> {
  const row = await kit.row<Record<string, string>>(
    `WITH sale AS (SELECT o.* FROM orders o WHERE o.store_id = $1 AND ${SALE})
     SELECT (SELECT count(*) FROM sale)::text AS orders,
            (SELECT coalesce(sum(subtotal_minor), 0) FROM sale)::text AS gross,
            (SELECT coalesce(sum(discount_minor), 0) FROM sale)::text AS discounts,
            (SELECT coalesce(sum(total_minor), 0) FROM sale)::text AS total,
            (SELECT coalesce(sum(amount_minor), 0) FROM payment_transactions WHERE store_id = $1 AND kind = 'refund')::text AS refunded,
            (SELECT count(*) FROM payment_transactions WHERE store_id = $1 AND kind = 'refund')::text AS refunds,
            (SELECT count(*) FROM returns WHERE store_id = $1 AND status = 'received')::text AS returns,
            (SELECT coalesce(sum(CASE kind WHEN 'capture' THEN amount_minor WHEN 'correction' THEN -amount_minor ELSE 0 END), 0) FROM payment_transactions WHERE store_id = $1)::text AS collected,
            (SELECT coalesce(sum(l.quantity), 0) FROM order_lines l JOIN sale s ON s.id = l.order_id)::text AS units,
            (SELECT coalesce(sum(total_minor), 0) FROM invoices WHERE store_id = $1)::text AS invoiced,
            (SELECT coalesce(sum(total_minor), 0) FROM credit_notes WHERE store_id = $1)::text AS noted`,
    [shop.merchant.storeId],
  );
  return row ?? {};
}

async function counted(shop: TaxShop): Promise<Record<string, string>> {
  const row = await kit.row<Record<string, string>>(
    `SELECT (SELECT coalesce(sum(orders), 0) FROM report_hours WHERE store_id = $1)::text AS orders,
            (SELECT coalesce(sum(gross), 0) FROM report_hours WHERE store_id = $1)::text AS gross,
            (SELECT coalesce(sum(discounts), 0) FROM report_hours WHERE store_id = $1)::text AS discounts,
            (SELECT coalesce(sum(total), 0) FROM report_hours WHERE store_id = $1)::text AS total,
            (SELECT coalesce(sum(refunded), 0) FROM report_hours WHERE store_id = $1)::text AS refunded,
            (SELECT coalesce(sum(refunds), 0) FROM report_hours WHERE store_id = $1)::text AS refunds,
            (SELECT coalesce(sum(returns), 0) FROM report_hours WHERE store_id = $1)::text AS returns,
            (SELECT coalesce(sum(collected), 0) FROM report_method_hours WHERE store_id = $1)::text AS collected,
            (SELECT coalesce(sum(units), 0) FROM report_items WHERE store_id = $1 AND kind = 'variant')::text AS units,
            (SELECT coalesce(sum(taxable + vat), 0) FROM report_tax_hours WHERE store_id = $1)::text AS invoiced,
            (SELECT coalesce(sum(credit_taxable + credit_vat), 0) FROM report_tax_hours WHERE store_id = $1)::text AS noted`,
    [shop.merchant.storeId],
  );
  return row ?? {};
}

describe('random walks of orders and money', () => {
  it.each([
    [1, { registered: true, inclusive: true }],
    [2, { registered: true, inclusive: false }],
    [3, { registered: false }],
  ])('seed %i: the aggregates equal the raw tables and a rebuild', async (seed, options) => {
    const shop = await kit.newShop({ ...options, priceMinor: 9999n, deliveryMinor: 1500n, codFeeMinor: 300n });
    const other = await kit.addVariant(shop, 4500n);
    await kit.admin.query("INSERT INTO coupons (store_id, id, code, kind, percent) VALUES ($1, gen_random_uuid(), 'TEN', 'percent', '10')", [shop.merchant.storeId]);
    await walk(shop, seed, [shop.variantId, other.variantId]);
    await kit.settle();

    const expected = await raw(shop);
    expect(Number(expected['orders'])).toBeGreaterThan(3);
    expect(Number(expected['refunds'])).toBeGreaterThan(0);
    expect(await counted(shop)).toEqual(expected);

    const byEvents = await aggregatesOf(kit, shop);
    const rebuild = createMaintenance({ repository: createPostgresMaintenance(kit.http.h.td.db), mismatch: () => undefined, version: 100 + seed, pageSize: 7 });
    while ((await kit.row('SELECT 1 FROM report_state WHERE store_id = $1 AND version = $2 AND backfilled_at IS NOT NULL', [shop.merchant.storeId, 100 + seed])) === undefined) await rebuild.backfill();
    expect(await aggregatesOf(kit, shop)).toEqual(byEvents);
  });
});
