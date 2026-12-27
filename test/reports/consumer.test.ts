// RPT-2 (spec 18.10): the consumer counts an order once however often and in whatever order its events arrive, and it runs after
// the order's transaction, never inside it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReportKit, type ReportKit, type TaxShop } from './kit.ts';

let kit: ReportKit;
beforeAll(async () => {
  kit = await createReportKit();
});
afterAll(async () => {
  await kit.close();
});

const snapshot = (shop: TaxShop) =>
  kit.rows('SELECT bucket, orders, gross, total, refunded, refunds, goods_refunded FROM report_hours WHERE store_id = $1 ORDER BY bucket', [shop.merchant.storeId]);

async function paidAndRefunded(shop: TaxShop): Promise<void> {
  const placed = await kit.place(shop, { quantity: 2 });
  await kit.pay(shop, placed.orderId);
  const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
  await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }] });
}

describe('the consumer of the report aggregates', () => {
  it('counts nothing inside the order transaction', async () => {
    const shop = await kit.newShop();
    await kit.place(shop);
    expect(await snapshot(shop)).toEqual([]);
    await kit.settle();
    expect(await snapshot(shop)).toHaveLength(1);
  });

  it('delivering every event again changes nothing', async () => {
    const shop = await kit.newShop();
    await paidAndRefunded(shop);
    await kit.settle();
    const first = await snapshot(shop);
    await kit.admin.query('DELETE FROM outbox_processed WHERE store_id = $1', [shop.merchant.storeId]);
    await kit.admin.query('UPDATE outbox_events SET done_at = NULL, attempts = 0 WHERE store_id = $1', [shop.merchant.storeId]);
    await kit.settle();
    expect(await snapshot(shop)).toEqual(first);
    expect(first[0]).toMatchObject({ orders: '1', gross: '20000', refunded: '10000', refunds: '1' });
  });

  it('the newest event first, or only one of them, gives the same numbers', async () => {
    const shop = await kit.newShop();
    await paidAndRefunded(shop);
    // Only the last event of the order is delivered: the whole order is counted from it.
    await kit.admin.query(
      `UPDATE outbox_events SET done_at = now() WHERE store_id = $1 AND id <> (SELECT id FROM outbox_events WHERE store_id = $1 AND type = 'refund.recorded')`,
      [shop.merchant.storeId],
    );
    await kit.settle();
    const one = await snapshot(shop);
    expect(one[0]).toMatchObject({ orders: '1', gross: '20000', refunded: '10000', refunds: '1' });
    await kit.admin.query('UPDATE outbox_events SET done_at = NULL, attempts = 0 WHERE store_id = $1', [shop.merchant.storeId]);
    await kit.settle();
    expect(await snapshot(shop)).toEqual(one);
  });
});
