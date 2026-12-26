// INV-1: the invoice is issued once, in the transaction that moves the order to collected, only for a registered store.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaxKit, type TaxKit } from './kit.ts';
import { readPayload } from '../../src/modules/tax/index.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

const invoicesOf = (orderId: string) => kit.rows<{ number: string; total_minor: string; tax_minor: string }>('SELECT number, total_minor::text, tax_minor::text FROM invoices WHERE order_id = $1', [orderId]);

describe('INV-1: the invoice is issued when the order is paid', () => {
  it('not before: a placed, confirmed or delivered order has none', async () => {
    const shop = await kit.newShop({ registered: true });
    const placed = await kit.place(shop);
    expect(await invoicesOf(placed.orderId)).toHaveLength(0);
    for (const action of ['confirm', 'ship', 'deliver'] as const) {
      await kit.orders.perform(shop.merchant.actor, placed.orderId, { action });
      expect(await invoicesOf(placed.orderId)).toHaveLength(0);
    }
    await kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'collect' });
    expect(await invoicesOf(placed.orderId)).toHaveLength(1);
  });

  it('carries the order\'s own totals, tax and frozen parties, and its number is INV-000001 for the first of a store', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true, deliveryMinor: 2000n });
    const placed = await kit.place(shop, { quantity: 2 });
    await kit.pay(shop, placed.orderId);
    const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
    const docs = await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId);
    const invoice = docs.invoice;
    expect(invoice).not.toBeNull();
    expect(invoice).toMatchObject({
      number: 'INV-000001',
      orderNumber: order.number,
      currency: 'SAR',
      country: 'SA',
      taxNumber: '300000000000003',
      rate: '15',
      inclusive: true,
      totalMinor: order.totalMinor,
      taxMinor: order.tax?.taxMinor,
      subtotalMinor: order.subtotalMinor,
      deliveryMinor: '2000',
      seller: { nameAr: 'مؤسسة النور للتجارة', addressAr: 'الرياض، حي الملز، شارع العليا 12' },
      buyer: { name: 'سعد العتيبي', phone: order.customer.phone },
    });
    expect(invoice?.buyer.address).toContain('شارع الملك فهد');
    expect(invoice?.lines).toHaveLength(1);
    expect(invoice?.lines[0]).toMatchObject({ quantity: 2, unitPriceMinor: '10000', lineTotalMinor: '20000', taxableMinor: '20000', rate: '15', exempt: false });
    // the tax of the lines and of the delivery add up to the invoice's
    const lineTax = BigInt(invoice?.lines[0]?.taxMinor ?? '0');
    expect(lineTax + BigInt(invoice?.deliveryTaxMinor ?? '0') + BigInt(invoice?.codFeeTaxMinor ?? '0')).toBe(BigInt(invoice?.taxMinor ?? '-1'));
  });

  it('has the Saudi QR (the five fields of the invoice) and Egypt\'s has none', async () => {
    const sa = await kit.newShop({ registered: true });
    const placedSa = await kit.place(sa);
    await kit.pay(sa, placedSa.orderId);
    const invoice = (await kit.tax.documentsOfOrder(sa.merchant.actor, placedSa.orderId)).invoice;
    expect(invoice?.qr).not.toBeNull();
    const fields = readPayload(invoice?.qr?.payload ?? '');
    expect(fields.get(1)).toBe('مؤسسة النور للتجارة');
    expect(fields.get(2)).toBe('300000000000003');
    expect(fields.get(4)).toBe('100.00');
    expect(fields.get(5)).toBe('13.04');
    expect(fields.get(3)).toBe(invoice?.issuedAt.toISOString().replace(/\.\d{3}Z$/u, 'Z'));
    expect(invoice?.qr?.svg.startsWith('<svg')).toBe(true);

    const eg = await kit.newShop({ currency: 'EGP', registered: true });
    const placedEg = await kit.place(eg);
    await kit.pay(eg, placedEg.orderId);
    const egInvoice = (await kit.tax.documentsOfOrder(eg.merchant.actor, placedEg.orderId)).invoice;
    expect(egInvoice).toMatchObject({ country: 'EG', currency: 'EGP', taxNumber: '123456789', rate: '14', qr: null });
  });

  it('never twice: the same event again, a correction and a second collection leave one invoice', async () => {
    const shop = await kit.newShop({ registered: true });
    const placed = await kit.place(shop);
    await kit.pay(shop, placed.orderId);
    await kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'fix_uncollect', reason: 'collected by mistake' });
    expect(await invoicesOf(placed.orderId)).toHaveLength(1);
    await kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'collect' });
    expect(await invoicesOf(placed.orderId)).toHaveLength(1);
  });

  it('never twice under two events at once: one collect wins, the other is refused, one invoice', async () => {
    const shop = await kit.newShop({ registered: true });
    const placed = await kit.place(shop);
    for (const action of ['confirm', 'ship', 'deliver'] as const) await kit.orders.perform(shop.merchant.actor, placed.orderId, { action });
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'collect' })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await invoicesOf(placed.orderId)).toHaveLength(1);
  });

  it('an unregistered store issues none', async () => {
    const shop = await kit.newShop({});
    const placed = await kit.place(shop);
    await kit.pay(shop, placed.orderId);
    expect(await invoicesOf(placed.orderId)).toHaveLength(0);
  });
});
