// RPT-5 (spec 18.10): orders, gross, discounts, delivery, fees, tax, total and net; net = gross less discounts less the goods
// refunded, a refund counting in the period it happened; cancelled orders; payments, refunds and returns; the week and month
// grouping and the period before.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReportKit, type ReportKit } from './kit.ts';

let kit: ReportKit;
beforeAll(async () => {
  kit = await createReportKit();
});
afterAll(async () => {
  await kit.close();
});

describe('the sales figures', () => {
  it('sums an order, and a partial refund in a later period lowers that later period', async () => {
    const shop = await kit.newShop({ priceMinor: 10000n, deliveryMinor: 2000n, codFeeMinor: 500n });
    await kit.admin.query("INSERT INTO coupons (store_id, id, code, kind, percent) VALUES ($1, gen_random_uuid(), 'TEN', 'percent', '10')", [shop.merchant.storeId]);
    kit.at('2030-04-10T09:00:00Z');
    const placed = await kit.place(shop, { quantity: 2, coupon: 'TEN' });
    await kit.pay(shop, placed.orderId);
    const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
    kit.at('2030-05-03T09:00:00Z');
    const done = await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }] });
    // a store not registered for tax gives back the unit price on a manual refund (the existing rule)
    expect(done.refund.amountMinor).toBe('10000');

    const april = await kit.report(shop, 'sales', '2030-04-01', '2030-04-30', { by: 'month' });
    expect(april.totals).toMatchObject({ orders: '1', gross: '20000', discounts: '2000', shipping: '2000', cod_fees: '500', tax: '0', total: '20500', net: '18000' });
    const may = await kit.report(shop, 'sales', '2030-05-01', '2030-05-31', { by: 'month' });
    expect(may.totals).toMatchObject({ orders: '0', gross: '0', net: '-10000' });
    // the period before May is April's last 31 days
    expect(may.previous).toMatchObject({ orders: '1', net: '18000' });

    const refunds = await kit.report(shop, 'refunds', '2030-05-01', '2030-05-31', { by: 'month' });
    expect(refunds.totals).toMatchObject({ refunds: '1', refunded: '10000' });
    const payments = await kit.report(shop, 'payments', '2030-04-01', '2030-05-31');
    expect(payments.rows).toEqual([expect.objectContaining({ method: 'cod', collected: '20500', captures: '1', refunded: '10000', refunds: '1' })]);
  });

  it('a cancelled order that took no money is no sale', async () => {
    const shop = await kit.newShop();
    kit.at('2030-06-02T09:00:00Z');
    const placed = await kit.place(shop);
    await kit.settle();
    await kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'confirm' });
    await kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'cancel', reason: 'no' });
    const view = await kit.report(shop, 'sales', '2030-06-02', '2030-06-02');
    expect(view.totals).toMatchObject({ orders: '0', gross: '0', total: '0', net: '0' });
  });

  it('a received return is counted with the money it gave back', async () => {
    const shop = await kit.newShop();
    kit.at('2030-07-01T09:00:00Z');
    const placed = await kit.place(shop, { quantity: 2 });
    await kit.pay(shop, placed.orderId);
    const lineId = (await kit.orders.getOrder(shop.merchant.actor, placed.orderId)).lines[0]?.id ?? '';
    const asked = await kit.orders.requestReturn(shop.merchant.actor, placed.orderId, { reason: 'too small', lines: [{ lineId, quantity: 1 }] });
    await kit.orders.decideReturn(shop.merchant.actor, placed.orderId, asked.id, { approve: true });
    await kit.orders.receiveReturn(shop.merchant.actor, placed.orderId, asked.id, { lines: [{ lineId, receivedQuantity: 1, disposition: 'restock' }] });
    const view = await kit.report(shop, 'refunds', '2030-07-01', '2030-07-01');
    expect(view.totals).toMatchObject({ returns: '1', returned_minor: '10000', refunds: '1', refunded: '10000' });
  });

  it('groups by week from Sunday and by month', async () => {
    const shop = await kit.newShop();
    for (const day of ['2030-08-03', '2030-08-04', '2030-08-10', '2030-09-01']) {
      kit.at(`${day}T09:00:00Z`);
      await kit.place(shop);
    }
    const weeks = await kit.report(shop, 'sales', '2030-08-01', '2030-09-01', { by: 'week' });
    expect(weeks.rows.filter((r) => r['orders'] !== '0').map((r) => [r['period'], r['orders']])).toEqual([['2030-07-28', '1'], ['2030-08-04', '2'], ['2030-09-01', '1']]);
    const months = await kit.report(shop, 'sales', '2030-08-01', '2030-09-01', { by: 'month' });
    expect(months.rows.map((r) => [r['period'], r['orders']])).toEqual([['2030-08-01', '3'], ['2030-09-01', '1']]);
  });
});
