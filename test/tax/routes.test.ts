// TAX-9, INV-9: the routes demand the scope of what they do, another store's id is a 404, and the order reads carry its tax.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Actor, } from '../../src/kernel/actor.ts';
import { createTaxKit, base, type TaxKit } from './kit.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

const staff = (storeId: string, ...scopes: Actor['scopes'] extends ReadonlySet<infer S> ? S[] : never): Actor => ({ kind: 'staff', id: randomUUID(), storeId, scopes: new Set(scopes) });

describe('TAX-9: the settings and product class routes', () => {
  it('read and write settings need their own scopes', async () => {
    const shop = await kit.newShop({ registered: true });
    const reader = staff(shop.merchant.storeId, 'read_settings');
    await expect(kit.tax.settings(reader)).resolves.toMatchObject({ registered: true });
    await expect(kit.tax.saveSettings(reader, await kit.tax.settings(reader))).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(kit.tax.settings(staff(shop.merchant.storeId, 'read_orders'))).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('a product is standard until it is set exempt, and back', async () => {
    const shop = await kit.newShop({ registered: true });
    const url = `${base(shop)}/tax/product-classes`;
    expect((await kit.panel(shop, 'GET', `${url}?ids=${shop.productId}`)).body).toMatchObject({ [shop.productId]: 'standard' });
    expect((await kit.panel(shop, 'PUT', `${url}/${shop.productId}`, { taxClass: 'exempt' })).status).toBe(200);
    expect((await kit.panel(shop, 'GET', `${url}?ids=${shop.productId}`)).body).toMatchObject({ [shop.productId]: 'exempt' });
    expect((await kit.panel(shop, 'PUT', `${url}/${shop.productId}`, { taxClass: 'standard' })).status).toBe(200);
    expect((await kit.panel(shop, 'PUT', `${url}/${shop.productId}`, { taxClass: 'zero' })).status).toBe(400);
    expect((await kit.panel(shop, 'PUT', `${url}/${randomUUID()}`, { taxClass: 'exempt' })).status).toBe(404);
  });

  it('an exempt product makes an order line without tax', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: false });
    await kit.panel(shop, 'PUT', `${base(shop)}/tax/product-classes/${shop.productId}`, { taxClass: 'exempt' });
    const placed = await kit.place(shop);
    const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
    expect(order.lines[0]?.tax).toMatchObject({ exempt: true, taxMinor: '0' });
    expect(order.tax).toMatchObject({ taxMinor: '0' });
  });
});

describe('INV-9: reading the documents', () => {
  it('lists and reads invoices and credit notes with the order scope only', async () => {
    const shop = await kit.newShop({ registered: true });
    const placed = await kit.place(shop, { quantity: 2 });
    await kit.pay(shop, placed.orderId);
    const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }] });
    const list = (await kit.panel(shop, 'GET', `${base(shop)}/sales/invoices`)).body as { items: { id: string; number: string }[] };
    expect(list.items.map((i) => i.number)).toEqual(['INV-000001']);
    expect((await kit.panel(shop, 'GET', `${base(shop)}/sales/invoices/${list.items[0]?.id}`)).body).toMatchObject({ number: 'INV-000001' });
    const notes = (await kit.panel(shop, 'GET', `${base(shop)}/sales/credit-notes`)).body as { items: { id: string; number: string }[] };
    expect(notes.items.map((n) => n.number)).toEqual(['CN-000001']);
    expect((await kit.panel(shop, 'GET', `${base(shop)}/sales/credit-notes/${notes.items[0]?.id}`)).status).toBe(200);
    expect((await kit.panel(shop, 'GET', `${base(shop)}/sales/orders/${placed.orderId}/documents`)).body).toMatchObject({ invoice: { number: 'INV-000001' } });
    const reader = staff(shop.merchant.storeId, 'read_orders');
    await expect(kit.tax.listInvoices(reader, {})).resolves.toBeDefined();
    await expect(kit.tax.listInvoices(staff(shop.merchant.storeId, 'read_products'), {})).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(kit.tax.listCreditNotes(staff(shop.merchant.storeId, 'read_settings'), {})).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('another store sees none of it, and its id in the path is a 404', async () => {
    const mine = await kit.newShop({ registered: true });
    const other = await kit.newShop({ registered: true });
    const placed = await kit.place(mine);
    await kit.pay(mine, placed.orderId);
    const theirs = (await kit.panel(mine, 'GET', `${base(mine)}/sales/invoices`)).body as { items: { id: string }[] };
    const id = theirs.items[0]?.id ?? '';
    expect(((await kit.panel(other, 'GET', `${base(other)}/sales/invoices`)).body as { items: unknown[] }).items).toEqual([]);
    expect((await kit.panel(other, 'GET', `${base(other)}/sales/invoices/${id}`)).status).toBe(404);
    expect((await kit.panel(other, 'GET', `${base(other)}/sales/invoices/${id}/print`)).status).toBe(404);
    expect((await kit.panel(other, 'GET', `${base(mine)}/sales/invoices`)).status).toBe(404);
    expect((await kit.panel(mine, 'GET', `${base(mine)}/sales/invoices`, undefined, null)).status).toBe(401);
  });

  it('the order reads carry the tax lines for a registered store and none otherwise', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const plain = await kit.newShop();
    const a = await kit.orders.getOrder(shop.merchant.actor, (await kit.place(shop)).orderId);
    const b = await kit.orders.getOrder(plain.merchant.actor, (await kit.place(plain)).orderId);
    expect(a.tax).toMatchObject({ rate: '15', inclusive: true, taxMinor: '1304' });
    expect(a.lines[0]?.tax).toBeDefined();
    expect(b.tax).toBeUndefined();
  });
});
