// RPT-13 and RPT-14 (spec 18.10): an export is made by a job, in UTF-8 with a BOM, with the formula guard and headers in the
// asked language; one at a time per store; its link is signed and ends; the file is deleted after seven days.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReportKit, type ReportKit, type TaxShop } from './kit.ts';

let kit: ReportKit;
beforeAll(async () => {
  kit = await createReportKit({ pageSize: 2 });
});
afterAll(async () => {
  await kit.close();
});

const linkParts = (path: string) => {
  const url = new URL(path, 'http://x');
  const [, , , storeId, id] = url.pathname.split('/');
  return { storeId: storeId ?? '', id: id ?? '', expires: url.searchParams.get('expires') ?? '', signature: url.searchParams.get('signature') ?? '' };
};

async function made(shop: TaxShop, kind: string, lang: 'ar' | 'en' = 'en') {
  const asked = await kit.exports.request(shop.merchant.actor, kind, { lang });
  expect(asked.status).toBe('queued');
  expect(asked.downloadPath).toBeNull();
  await kit.exports.runDue();
  const done = await kit.exports.latest(shop.merchant.actor, kind);
  expect(done?.status).toBe('ready');
  const link = linkParts(done?.downloadPath ?? '');
  const file = await kit.exports.download(link.storeId, link.id, link.expires, link.signature);
  return { done, link, text: Buffer.from(file.bytes).toString('utf8'), filename: file.filename };
}

describe('the file', () => {
  it('has a BOM, headers in the asked language and guards a cell that starts like a formula', async () => {
    const shop = await kit.newShop();
    await kit.admin.query("UPDATE catalog_products SET title_en = '=HYPERLINK(1)', title_ar = '+danger' WHERE store_id = $1", [shop.merchant.storeId]);
    kit.at('2030-04-10T09:00:00Z');
    await kit.place(shop);
    await kit.settle();
    const english = await made(shop, 'list-products', 'en');
    expect(english.text.charCodeAt(0)).toBe(0xfeff);
    expect(english.filename).toMatch(/^products-\d{4}-\d{2}-\d{2}\.csv$/u);
    expect(english.text).toContain("'=HYPERLINK(1)");
    expect(english.text).not.toMatch(/(^|,)=HYPERLINK/mu);
    const arabic = await made(shop, 'list-products', 'ar');
    expect(arabic.text.split('\r\n')[0]).not.toBe(english.text.split('\r\n')[0]);
    expect(arabic.text).toContain("'+danger");
  });

  it('writes a negative amount as a number, not as guarded text', async () => {
    const shop = await kit.newShop();
    kit.at('2030-05-10T09:00:00Z');
    const placed = await kit.place(shop, { quantity: 2 });
    await kit.pay(shop, placed.orderId);
    const lineId = (await kit.orders.getOrder(shop.merchant.actor, placed.orderId)).lines[0]?.id ?? '';
    kit.at('2030-06-03T09:00:00Z');
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] });
    await kit.settle();
    await kit.exports.request(shop.merchant.actor, 'sales', { from: '2030-06-03', to: '2030-06-03', lang: 'en' });
    await kit.exports.runDue();
    const link = linkParts((await kit.exports.latest(shop.merchant.actor, 'sales'))?.downloadPath ?? '');
    const text = Buffer.from((await kit.exports.download(link.storeId, link.id, link.expires, link.signature)).bytes).toString('utf8');
    expect(text).toContain(',-100.00');
    expect(text).not.toContain("'-");
  });

  it('the product, order and shopper lists are made the same way, a page at a time', async () => {
    const shop = await kit.newShop();
    for (let i = 0; i < 5; i += 1) await kit.place(shop);
    const orders = await made(shop, 'list-orders');
    expect(orders.text.trim().split('\r\n')).toHaveLength(6);
    const shoppers = await made(shop, 'list-shoppers');
    expect(shoppers.text.trim().split('\r\n')).toHaveLength(6);
    const products = await made(shop, 'list-products');
    expect(products.text.trim().split('\r\n').length).toBeGreaterThanOrEqual(2);
  });
});

describe('one at a time, the link and the seven days', () => {
  it('refuses a second export while one waits, and a list export needs the right that reads the list', async () => {
    const shop = await kit.newShop();
    await kit.exports.request(shop.merchant.actor, 'sales', {});
    await expect(kit.exports.request(shop.merchant.actor, 'list-orders', {})).rejects.toMatchObject({ code: 'reports.export_busy' });
    await kit.exports.runDue();
    await expect(kit.exports.request(shop.merchant.actor, 'list-orders', {})).resolves.toMatchObject({ status: 'queued' });
    await kit.exports.runDue();
    await expect(kit.exports.request({ ...shop.merchant.actor, kind: 'staff', scopes: new Set(['read_products']) }, 'list-orders', {})).rejects.toMatchObject({ code: 'actor.scope_missing' });
  });

  it('a link is signed, ends after ten minutes and the file is deleted after seven days', async () => {
    const shop = await kit.newShop();
    await kit.place(shop);
    const first = await made(shop, 'list-orders');
    const { storeId, id, expires, signature } = first.link;
    await expect(kit.exports.download(storeId, id, String(Number(expires) + 60_000), signature)).rejects.toMatchObject({ code: 'reports.link_invalid' });
    await expect(kit.exports.download(storeId, id, expires, signature.replace(/.$/u, (c) => (c === '0' ? '1' : '0')))).rejects.toMatchObject({ code: 'reports.link_invalid' });
    kit.http.h.clock.advance(11 * 60_000);
    await expect(kit.exports.download(storeId, id, expires, signature)).rejects.toMatchObject({ code: 'reports.link_invalid' });
    // a new link is given on each look while the file is there
    const again = linkParts((await kit.exports.latest(shop.merchant.actor, 'list-orders'))?.downloadPath ?? '');
    await expect(kit.exports.download(again.storeId, again.id, again.expires, again.signature)).resolves.toBeDefined();

    const before = await kit.bucket.keys(`blobs/${storeId}/`);
    expect(before).toHaveLength(1);
    await kit.exports.sweep();
    expect(await kit.bucket.keys(`blobs/${storeId}/`)).toEqual(before);
    kit.http.h.clock.advance(7 * 24 * 3_600_000);
    expect(await kit.exports.sweep()).toBeGreaterThan(0);
    expect(await kit.bucket.keys(`blobs/${storeId}/`)).toEqual([]);
    expect(await kit.exports.latest(shop.merchant.actor, 'list-orders')).toMatchObject({ status: 'expired', downloadPath: null });
  });
});
