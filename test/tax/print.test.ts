// INV-10: the printable invoice and credit note: RTL Arabic by default, English on request, escaped, QR inline for Saudi stores only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaxKit, base, type TaxKit } from './kit.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

async function invoiceOf(options: Parameters<TaxKit['newShop']>[0]) {
  const shop = await kit.newShop({ registered: true, ...options });
  const placed = await kit.place(shop, { quantity: 2 });
  await kit.pay(shop, placed.orderId);
  const docs = await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId);
  if (docs.invoice === null) throw new Error('the paid order has no invoice');
  return { shop, placed, invoice: docs.invoice };
}

describe('INV-10: the printed invoice', () => {
  it('is Arabic and right to left by default, with the numbers, the totals and an inline QR', async () => {
    const { shop, invoice } = await invoiceOf({});
    const reply = await kit.panel(shop, 'GET', `${base(shop)}/sales/invoices/${invoice.id}/print`);
    const html = String(reply.body);
    expect(reply.status).toBe(200);
    expect(String(reply.headers['content-type'])).toContain('text/html');
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('INV-000001');
    expect(html).toContain('مؤسسة النور للتجارة');
    expect(html).toContain('300000000000003');
    expect(html).toContain('<svg');
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/u);
  });

  it('is English and left to right on request', async () => {
    const { shop, invoice } = await invoiceOf({});
    const html = String((await kit.panel(shop, 'GET', `${base(shop)}/sales/invoices/${invoice.id}/print?lang=en`)).body);
    expect(html).toContain('dir="ltr"');
    expect(html).toContain('Simplified Tax Invoice');
    expect(html).toContain('Al Noor Trading');
  });

  it('an Egyptian invoice has no QR', async () => {
    const { shop, invoice } = await invoiceOf({ currency: 'EGP' });
    const html = String((await kit.panel(shop, 'GET', `${base(shop)}/sales/invoices/${invoice.id}/print`)).body);
    expect(html).not.toContain('<svg');
    expect(html).toContain('123456789');
  });

  it('escapes what a shopper or a merchant typed', async () => {
    const { shop, invoice } = await invoiceOf({});
    // The invoice is frozen, so the hostile text goes through the view, as a name that reached it would.
    const { invoiceHtml } = await import('../../src/modules/tax/http/invoice-html.ts');
    const html = invoiceHtml({ ...invoice, buyer: { name: '<script>alert(1)</script>"&', phone: '1', address: 'x' } }, 'ar');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(shop.merchant.storeId).toBeTruthy();
  });

  it('a credit note prints with its own number and the invoice it corrects', async () => {
    const { shop, placed } = await invoiceOf({});
    const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }] });
    const note = (await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId)).creditNotes[0];
    const html = String((await kit.panel(shop, 'GET', `${base(shop)}/sales/credit-notes/${note?.id}/print?lang=en`)).body);
    expect(html).toContain('CN-000001');
    expect(html).toContain('INV-000001');
    expect(html).toContain('Credit Note');
  });
});
