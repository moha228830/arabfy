// ZTC-12: the printed invoice shows the phase-2 QR (tags 1 to 9) once the document is signed, and the phase-1 QR before: the same
// QR ZATCA holds, which a scanner reads back to the invoice's seller, total and tax.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readQr } from '../../src/apps/zatca/sign.ts';
import { qrSvg } from '../../src/modules/tax/index.ts';
import { LARGEST_VERSION } from '../../src/modules/tax/domain/qr-matrix.ts';
import { createZatcaKit, type ZatcaKit } from './kit.ts';

let kit: ZatcaKit;
beforeAll(async () => {
  kit = await createZatcaKit();
});
afterAll(async () => {
  await kit.close();
});

describe('ZTC-12: the printed QR', () => {
  it('is the five-tag QR before signing and the nine-tag QR of the signed document after', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    const { invoiceId } = await kit.invoice(shop);
    const base = `/v1/stores/${shop.merchant.storeId}/sales/invoices/${invoiceId}`;
    const before = (await kit.call(shop, 'GET', base)).body as { qr: { payload: string } };
    expect([...readQr(before.qr.payload).keys()]).toEqual([1, 2, 3, 4, 5]);
    await kit.einvoice.signDue();
    const after = (await kit.call(shop, 'GET', base)).body as { qr: { payload: string; svg: string }; totalMinor: string };
    const stored = await kit.row<{ qr: string }>('SELECT qr FROM einvoice_submissions WHERE store_id = $1', [shop.merchant.storeId]);
    expect(after.qr.payload).toBe(stored?.qr);
    expect([...readQr(after.qr.payload).keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(readQr(after.qr.payload).get(2)).toBe('300000000000003');
    expect(after.qr.svg).toBe(qrSvg(after.qr.payload, 160, LARGEST_VERSION));
    const html = String((await kit.call(shop, 'GET', `${base}/print`)).body);
    expect(html).toContain(qrSvg(after.qr.payload, 160, LARGEST_VERSION));
  });

  it('keeps the same QR on the list and the order\'s documents', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    const { orderId } = await kit.invoice(shop);
    await kit.einvoice.signDue();
    const docs = await kit.tax.documentsOfOrder(shop.merchant.actor, orderId);
    const listed = await kit.tax.listInvoices(shop.merchant.actor, {});
    expect(listed.items[0]?.qr?.payload).toBe(docs.invoice?.qr?.payload);
    expect([...readQr(docs.invoice?.qr?.payload ?? '').keys()].length).toBe(9);
  });
});
