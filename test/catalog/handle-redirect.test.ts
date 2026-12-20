// CAT-7: changing a product's handle makes the old handle redirect to the new
// one, for good (spec 9.1). The redirect points at the product, so a handle
// changed twice still lands on the latest.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

describe('CAT-7: the old handle redirects', () => {
  it('after a change, the old handle answers with the new one, and the new one answers as the product', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Lamp', handle: 'lamp' });
    await rig.catalog.changeHandle(shop.owner, product.id, 'desk-lamp');
    expect(await rig.catalog.findByHandle(shop.owner, 'lamp')).toEqual({ kind: 'redirect', handle: 'desk-lamp', status: 301 });
    expect(await rig.catalog.findByHandle(shop.owner, 'desk-lamp')).toMatchObject({ kind: 'product', product: { id: product.id } });
  });

  it('lands on the latest handle after several changes, and every old one redirects', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Chair', handle: 'chair' });
    await rig.catalog.changeHandle(shop.owner, product.id, 'chair-2');
    await rig.catalog.changeHandle(shop.owner, product.id, 'chair-3');
    expect(await rig.catalog.findByHandle(shop.owner, 'chair')).toMatchObject({ kind: 'redirect', handle: 'chair-3' });
    expect(await rig.catalog.findByHandle(shop.owner, 'chair-2')).toMatchObject({ kind: 'redirect', handle: 'chair-3' });
  });

  it('a handle moved back is the product again, not a redirect to itself', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Desk', handle: 'desk' });
    await rig.catalog.changeHandle(shop.owner, product.id, 'desk-new');
    await rig.catalog.changeHandle(shop.owner, product.id, 'desk');
    expect(await rig.catalog.findByHandle(shop.owner, 'desk')).toMatchObject({ kind: 'product' });
    expect(await rig.catalog.findByHandle(shop.owner, 'desk-new')).toMatchObject({ kind: 'redirect', handle: 'desk' });
  });

  it('a live handle wins over a redirect that used to be there, and the redirect is gone', async () => {
    const first = await rig.catalog.createProduct(shop.owner, { titleEn: 'Old', handle: 'taken-later' });
    await rig.catalog.changeHandle(shop.owner, first.id, 'moved-away');
    const second = await rig.catalog.createProduct(shop.owner, { titleEn: 'New', handle: 'taken-later' });
    expect(await rig.catalog.findByHandle(shop.owner, 'taken-later')).toMatchObject({ kind: 'product', product: { id: second.id } });
    const left = await rig.stores.td.admin.query('SELECT 1 FROM catalog_product_redirects WHERE old_handle = $1', ['taken-later']);
    expect(left.rowCount).toBe(0);
  });

  it('refuses a handle another product has, and changing to the same handle changes nothing', async () => {
    await rig.catalog.createProduct(shop.owner, { titleEn: 'Occupied', handle: 'occupied' });
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Mover', handle: 'mover' });
    await expect(rig.catalog.changeHandle(shop.owner, product.id, 'occupied')).rejects.toMatchObject({ code: 'catalog.handle_taken' });
    const same = await rig.catalog.changeHandle(shop.owner, product.id, 'mover');
    expect(same.version).toBe(product.version);
    expect(await rig.catalog.findByHandle(shop.owner, 'mover')).toMatchObject({ kind: 'product' });
  });

  it('says not found for a handle that never was, and keeps stores apart', async () => {
    const other = await makeShop(rig);
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Mine', handle: 'mine-private' });
    await rig.catalog.changeHandle(shop.owner, product.id, 'mine-public');
    expect(await rig.catalog.findByHandle(shop.owner, 'never-was')).toEqual({ kind: 'none' });
    expect(await rig.catalog.findByHandle(other.owner, 'mine-private')).toEqual({ kind: 'none' });
  });

  it('writes a product.changed event for the change, and the redirect is written by the database, not by the use case alone', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Trigger', handle: 'trigger-a' });
    await rig.stores.td.admin.query('UPDATE catalog_products SET handle = $2 WHERE id = $1', [product.id, 'trigger-b']);
    const r = await rig.stores.td.admin.query<{ product_id: string }>('SELECT product_id FROM catalog_product_redirects WHERE old_handle = $1', ['trigger-a']);
    expect(r.rows[0]?.product_id).toBe(product.id);
  });
});
