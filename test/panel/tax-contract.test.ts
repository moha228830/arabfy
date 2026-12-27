// The tax screens against the REAL server (spec 18.8): the panel's own typed tax client, with its paths, its request bodies and
// its Zod schemas, is pointed at the real merchant API. A refused request or a parse failure here is a defect between the panel and
// the server, never a flaw of a hand-written mock.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi, type Api } from '../../apps/panel/src/api/api.ts';
import { createDownload } from '../../apps/panel/src/api/download.ts';
import { createHttp } from '../../apps/panel/src/api/http.ts';
import { createTaxKit, type TaxKit, type TaxShop } from '../tax/kit.ts';

let kit: TaxKit;
let shop: TaxShop;
let api: Api;

beforeAll(async () => {
  kit = await createTaxKit();
  shop = await kit.newShop();
  const door: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const method = (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).find((m) => m === (init?.method ?? 'GET'));
    if (method === undefined) throw new Error('a method the API has no route for');
    const payload = typeof init?.body === 'string' ? init.body : undefined;
    const response = await kit.server.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
    return new Response(response.statusCode === 204 ? null : response.body, { status: response.statusCode, headers: { 'content-type': response.headers['content-type'] ?? 'application/json' } });
  };
  const deps = { fetch: door, token: () => shop.merchant.owner.sessionToken, language: () => 'ar' as const };
  api = createApi(createHttp(deps), createDownload(deps));
});
afterAll(async () => {
  await kit.close();
});

describe('the panel against the tax routes', () => {
  it('reads the settings, saves them as the form sends them, and reads them back', async () => {
    const id = shop.merchant.storeId;
    expect(await api.tax.settings(id)).toMatchObject({ registered: false, country: 'SA', supported: true });
    const saved = await api.tax.saveSettings(id, { registered: true, country: 'SA', taxNumber: '300000000000003', rate: '15', pricesIncludeTax: false, taxShipping: true, taxCodFee: false, sellerNameAr: 'مؤسسة النور', sellerNameEn: '', sellerAddressAr: 'الرياض', sellerAddressEn: '' });
    expect(saved).toMatchObject({ registered: true, pricesIncludeTax: false, taxCodFee: false });
  });

  it('reads and sets a product class', async () => {
    const id = shop.merchant.storeId;
    expect(await api.tax.productClass(id, shop.productId)).toBe('standard');
    await api.tax.setProductClass(id, shop.productId, 'exempt');
    expect(await api.tax.productClass(id, shop.productId)).toBe('exempt');
    await api.tax.setProductClass(id, shop.productId, 'standard');
  });

  it('lists an invoice and a credit note, reads the documents of the order and the printed pages, and the order carries its tax', async () => {
    const id = shop.merchant.storeId;
    const placed = await kit.place(shop, { quantity: 2 });
    await kit.pay(shop, placed.orderId);
    const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }] });
    const invoices = await api.tax.invoices(id);
    const notes = await api.tax.creditNotes(id);
    expect(invoices.items.map((i) => i.number)).toEqual(['INV-000001']);
    expect(notes.items.map((n) => n.number)).toEqual(['CN-000001']);
    expect(await api.tax.documentsOfOrder(id, placed.orderId)).toMatchObject({ invoice: { number: 'INV-000001' }, creditNotes: [{ number: 'CN-000001' }] });
    const printed = await api.tax.printed(id, 'invoices', invoices.items[0]?.id ?? '', 'ar');
    expect(printed.text).toContain('dir="rtl"');
    expect((await api.tax.printed(id, 'credit-notes', notes.items[0]?.id ?? '', 'en')).text).toContain('Credit Note');
    const seen = await api.orders.get(id, placed.orderId);
    expect(seen.tax).toMatchObject({ rate: '15', inclusive: false });
    expect(seen.lines[0]?.tax?.exempt).toBe(false);
  });
});
