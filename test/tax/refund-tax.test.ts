// INV-5, INV-6 (spec 18.8): a partial refund of a taxed order gives back what the customer PAID for the units (the line's net share,
// the order discount and the tax of exclusive prices included, the last units taking the remainder), and the credit note carries the
// tax of WHAT was refunded: nothing for an exempt line, the line's frozen tax share for a taxed one, the delivery's share for delivery.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaxKit, type TaxKit, type TaxShop } from './kit.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

const notesOf = (orderId: string) => kit.rows<{ kind: string; total_minor: string; tax_minor: string }>('SELECT kind, total_minor::text, tax_minor::text FROM credit_notes WHERE order_id = $1 ORDER BY seq', [orderId]);

async function paid(shop: TaxShop, lines: readonly { variantId: string; quantity: number }[], coupon?: string) {
  const placed = await kit.place(shop, { lines, ...(coupon === undefined ? {} : { coupon }) });
  await kit.pay(shop, placed.orderId);
  const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
  return { placed, order };
}

describe('the amount a partial refund gives back', () => {
  it('exclusive 15%: one of two units gives back the price and its tax, and the second takes exactly the rest of the line', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: false, priceMinor: 10000n, deliveryMinor: 2000n });
    const { placed, order } = await paid(shop, [{ variantId: shop.variantId, quantity: 2 }]);
    expect(order.totalMinor).toBe('25300');
    const lineId = order.lines[0]?.id ?? '';
    const first = await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] });
    expect(first.refund.amountMinor).toBe('11500');
    const second = await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] });
    expect(BigInt(first.refund.amountMinor) + BigInt(second.refund.amountMinor)).toBe(23000n);
  });

  it('uneven shares: three units of 10.00 at 7.77% add up to exactly what was paid, 32.33', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: false, priceMinor: 1000n, rate: '7.77' });
    const other = await kit.addVariant(shop, 5000n);
    const { placed, order } = await paid(shop, [{ variantId: shop.variantId, quantity: 3 }, { variantId: other.variantId, quantity: 1 }]);
    const lineId = order.lines.find((l) => l.variantId === shop.variantId)?.id ?? '';
    const amounts: string[] = [];
    for (let i = 0; i < 3; i += 1) amounts.push((await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] })).refund.amountMinor);
    expect(amounts).toEqual(['1078', '1077', '1078']);
    expect(amounts.reduce((s, a) => s + BigInt(a), 0n)).toBe(3233n);
    expect((await notesOf(placed.orderId)).map((n) => n.tax_minor)).toEqual(['78', '77', '78']);
  });

  it('with an order discount the line shares are used: the line refunds what it paid after its part of the discount', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true, priceMinor: 10000n });
    const other = await kit.addVariant(shop, 10000n);
    await kit.admin.query("INSERT INTO coupons (store_id, id, code, kind, percent) VALUES ($1, gen_random_uuid(), 'TEN', 'percent', '10')", [shop.merchant.storeId]);
    const { placed, order } = await paid(shop, [{ variantId: shop.variantId, quantity: 3 }, { variantId: other.variantId, quantity: 1 }], 'TEN');
    const line = order.lines.find((l) => l.variantId === shop.variantId);
    const paidFor = BigInt(line?.lineTotalMinor ?? '0') - BigInt(line?.tax?.discountShareMinor ?? '0');
    expect(BigInt(line?.tax?.discountShareMinor ?? '0')).toBeGreaterThan(0n);
    let sum = 0n;
    for (let i = 0; i < 3; i += 1) sum += BigInt((await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: line?.id ?? '', quantity: 1 }] })).refund.amountMinor);
    expect(sum).toBe(paidFor);
  });

  it('an order of a store that is not registered still refunds the unit price', async () => {
    const shop = await kit.newShop({ priceMinor: 10000n });
    const { placed, order } = await paid(shop, [{ variantId: shop.variantId, quantity: 3 }]);
    expect((await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }] })).refund.amountMinor).toBe('10000');
  });

  it('the delivery of an exclusive order can be given back with its tax, and no more', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: false, priceMinor: 10000n, deliveryMinor: 1000n });
    const other = await kit.addVariant(shop, 10000n);
    const { placed, order } = await paid(shop, [{ variantId: shop.variantId, quantity: 1 }, { variantId: other.variantId, quantity: 1 }]);
    const lineId = order.lines[0]?.id ?? '';
    await expect(kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }], shippingMinor: '1151' })).rejects.toMatchObject({ code: 'payments.refund_shipping_exceeds' });
    const done = await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }], shippingMinor: '1150' });
    expect(done.refund.amountMinor).toBe('12650');
  });
});

describe('the tax a credit note carries', () => {
  it('an exempt line carries none, a taxed line its own tax, and delivery its share', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: false, priceMinor: 10000n, deliveryMinor: 1000n });
    const exempt = await kit.addVariant(shop, 5000n);
    await kit.admin.query("INSERT INTO product_tax_classes (store_id, product_id, tax_class) VALUES ($1, $2, 'exempt')", [shop.merchant.storeId, exempt.productId]);
    const { placed, order } = await paid(shop, [{ variantId: shop.variantId, quantity: 1 }, { variantId: exempt.variantId, quantity: 1 }]);
    const standardLine = order.lines.find((l) => l.variantId === shop.variantId)?.id ?? '';
    const exemptLine = order.lines.find((l) => l.variantId === exempt.variantId)?.id ?? '';
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: exemptLine, quantity: 1 }] });
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: standardLine, quantity: 1 }], shippingMinor: '600' });
    // the delivery is 10.00 with 1.50 tax (cap 11.50): 6.00 of it carries 0.78
    expect(await notesOf(placed.orderId)).toEqual([
      { kind: 'partial', total_minor: '5000', tax_minor: '0' },
      { kind: 'partial', total_minor: '12100', tax_minor: '1578' },
    ]);
  });

  it('the note that closes the order takes all the tax not yet credited, and the notes add up to the invoice', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: false, priceMinor: 10000n, deliveryMinor: 1000n });
    const exempt = await kit.addVariant(shop, 5000n);
    await kit.admin.query("INSERT INTO product_tax_classes (store_id, product_id, tax_class) VALUES ($1, $2, 'exempt')", [shop.merchant.storeId, exempt.productId]);
    const { placed, order } = await paid(shop, [{ variantId: shop.variantId, quantity: 1 }, { variantId: exempt.variantId, quantity: 1 }]);
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines.find((l) => l.variantId === exempt.variantId)?.id ?? '', quantity: 1 }] });
    await kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'return_after', reason: 'returned', refundedToCustomer: true });
    const invoice = (await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId)).invoice;
    const notes = await notesOf(placed.orderId);
    expect(notes.map((n) => n.tax_minor)).toEqual(['0', invoice?.taxMinor]);
    expect(notes.reduce((s, n) => s + BigInt(n.total_minor), 0n)).toBe(BigInt(invoice?.totalMinor ?? '0'));
  });
});
