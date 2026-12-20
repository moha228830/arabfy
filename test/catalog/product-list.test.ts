// The product list says how many products there are in all (gap 2 of the panel's report), so a screen can
// page through them and say "41 products" without loading every one.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
  for (let n = 0; n < 5; n += 1) await rig.catalog.createProduct(shop.owner, { titleEn: `Item ${String(n)}`, handle: `item-${String(n)}` });
  const live = await rig.catalog.createProduct(shop.owner, { titleEn: 'Live', handle: 'live-one' });
  await rig.catalog.generateVariants(shop.owner, live.id, { priceMinor: '100' });
  await rig.catalog.publishProduct(shop.owner, live.id);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

describe('the product list', () => {
  it('counts every product the filter matches, whatever the page holds', async () => {
    const page = await rig.catalog.listProducts(shop.owner, { limit: 2, offset: 0 });
    expect(page.items).toHaveLength(2);
    expect(page).toMatchObject({ total: 6, limit: 2, offset: 0 });
    const last = await rig.catalog.listProducts(shop.owner, { limit: 4, offset: 4 });
    expect(last.items).toHaveLength(2);
    expect(last).toMatchObject({ total: 6, limit: 4, offset: 4 });
  });

  it('keeps the total when the page is past the end', async () => {
    const past = await rig.catalog.listProducts(shop.owner, { limit: 10, offset: 100 });
    expect(past.items).toEqual([]);
    expect(past.total).toBe(6);
  });

  it('counts only the products of the status asked for', async () => {
    const active = await rig.catalog.listProducts(shop.owner, { status: 'active', limit: 1 });
    expect(active).toMatchObject({ total: 1, limit: 1, offset: 0 });
    expect(active.items.map((p) => p.handle)).toEqual(['live-one']);
    expect((await rig.catalog.listProducts(shop.owner, { status: 'draft' })).total).toBe(5);
    expect((await rig.catalog.listProducts(shop.owner, { status: 'archived' })).total).toBe(0);
  });

  it('never counts the products of another store', async () => {
    const other = await makeShop(rig);
    await rig.catalog.createProduct(other.owner, { titleEn: 'Theirs', handle: 'theirs-only' });
    expect((await rig.catalog.listProducts(other.owner, {})).total).toBe(1);
    expect((await rig.catalog.listProducts(shop.owner, {})).total).toBe(6);
  });
});
