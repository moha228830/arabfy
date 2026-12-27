// RPT-7 (spec 18.10): the tax report of a registered store adds up its invoices and takes off its credit notes, per rate and per
// month; a store that is not registered has none.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReportKit, type ReportKit } from './kit.ts';

let kit: ReportKit;
beforeAll(async () => {
  kit = await createReportKit();
});
afterAll(async () => {
  await kit.close();
});

describe('the tax report', () => {
  it('equals invoices less credit notes, per rate, with the exempt part at rate 0', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: false, priceMinor: 10000n, deliveryMinor: 1000n });
    const exempt = await kit.addVariant(shop, 5000n);
    await kit.admin.query("INSERT INTO product_tax_classes (store_id, product_id, tax_class) VALUES ($1, $2, 'exempt')", [shop.merchant.storeId, exempt.productId]);
    kit.at('2030-04-10T09:00:00Z');
    const placed = await kit.place(shop, { lines: [{ variantId: shop.variantId, quantity: 2 }, { variantId: exempt.variantId, quantity: 1 }] });
    await kit.pay(shop, placed.orderId);
    const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines.find((l) => l.variantId === shop.variantId)?.id ?? '', quantity: 1 }] });
    kit.at('2030-05-02T09:00:00Z');
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines.find((l) => l.variantId === exempt.variantId)?.id ?? '', quantity: 1 }] });

    const invoiced = await kit.row<{ total: string; tax: string }>('SELECT sum(total_minor)::text AS total, sum(tax_minor)::text AS tax FROM invoices WHERE store_id = $1', [shop.merchant.storeId]);
    const noted = await kit.row<{ total: string; tax: string }>('SELECT sum(total_minor)::text AS total, sum(tax_minor)::text AS tax FROM credit_notes WHERE store_id = $1', [shop.merchant.storeId]);
    const view = await kit.report(shop, 'tax', '2030-04-01', '2030-05-31');
    const sum = (key: string) => view.rows.reduce((total, row) => total + BigInt(row[key] ?? '0'), 0n);
    expect(sum('vat') - sum('credit_vat')).toBe(BigInt(invoiced?.tax ?? '0') - BigInt(noted?.tax ?? '0'));
    expect(sum('net_vat')).toBe(sum('vat') - sum('credit_vat'));
    expect(sum('taxable') + sum('vat') - sum('credit_taxable') - sum('credit_vat')).toBe(BigInt(invoiced?.total ?? '0') - BigInt(noted?.total ?? '0'));
    expect(view.rows.map((r) => [r['period'], r['rate'], r['taxable'], r['vat'], r['credit_taxable'], r['credit_vat']])).toEqual([
      ['2030-04', '0', '5000', '0', '0', '0'],
      ['2030-04', '15', '21000', '3150', '10000', '1500'],
      ['2030-05', '0', '0', '0', '5000', '0'],
    ]);
  });

  it('is refused for a store that is not registered', async () => {
    const shop = await kit.newShop();
    await expect(kit.report(shop, 'tax', '2030-04-01', '2030-04-30')).rejects.toMatchObject({ code: 'reports.tax_not_registered' });
  });
});
