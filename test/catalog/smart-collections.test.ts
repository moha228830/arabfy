// CAT-23: a smart collection (spec 18.5) puts products in by conditions on tag, brand, price, stock and a custom field,
// and keeps them right: a product that stops matching leaves it, one that starts matching joins it, with no job to run.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';
import { item } from './m22-kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

async function refusal(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  if (!(error instanceof AppError)) throw new Error('expected a refusal');
  return error;
}

const smart = (name: string, conditions: unknown) => rig.catalog.createCollection(shop.owner, { titleEn: name, kind: 'smart', conditions, status: 'active' });
async function members(collectionId: string): Promise<string[]> {
  const found = (await rig.catalog.listCollections(shop.owner)).find((c) => c.id === collectionId);
  return [...(found?.productIds ?? [])].toSorted();
}

describe('CAT-23: smart collections', () => {
  it('gains a product that is tagged, and loses it when the tag goes', async () => {
    const sale = await smart('On sale', { match: 'all', rules: [{ field: 'tag', value: 'sale' }] });
    const a = await item(rig, shop, 1000n);
    const b = await item(rig, shop, 1000n);
    expect(await members(sale.id)).toEqual([]);
    await rig.catalog.updateProduct(shop.owner, a.productId, { tags: ['Sale'] });
    expect(await members(sale.id)).toEqual([a.productId]);
    await rig.catalog.updateProduct(shop.owner, b.productId, { tags: ['sale', 'new'] });
    expect(await members(sale.id)).toEqual([a.productId, b.productId].toSorted());
    await rig.catalog.updateProduct(shop.owner, a.productId, { tags: ['new'] });
    expect(await members(sale.id)).toEqual([b.productId]);
  });

  it('follows the price: a price range gains and loses as a variant is repriced', async () => {
    const cheap = await smart('Under 5', { match: 'all', rules: [{ field: 'price', op: 'lte', value: '500' }] });
    const mid = await smart('Between', { match: 'all', rules: [{ field: 'price', op: 'gte', value: '501' }, { field: 'price', op: 'lte', value: '1500' }] });
    const p = await item(rig, shop, 1000n);
    expect(await members(cheap.id)).not.toContain(p.productId);
    expect(await members(mid.id)).toContain(p.productId);
    await rig.catalog.updateVariant(shop.owner, p.productId, p.variantId, { priceMinor: '400' });
    expect(await members(cheap.id)).toContain(p.productId);
    expect(await members(mid.id)).not.toContain(p.productId);
  });

  it('matches a brand without regard to case, and "any" is a union', async () => {
    const either = await smart('Acme or sale', { match: 'any', rules: [{ field: 'brand', value: 'ACME' }, { field: 'tag', value: 'clearance' }] });
    const a = await item(rig, shop, 1000n);
    const b = await item(rig, shop, 1000n);
    await rig.catalog.updateProduct(shop.owner, a.productId, { brand: 'acme' });
    await rig.catalog.updateProduct(shop.owner, b.productId, { tags: ['clearance'] });
    expect(await members(either.id)).toEqual([a.productId, b.productId].toSorted());
    await rig.catalog.updateProduct(shop.owner, a.productId, { brand: 'other' });
    expect(await members(either.id)).toEqual([b.productId]);
  });

  it('follows the stock: a product whose count runs out leaves "in stock" and joins again when restocked', async () => {
    const inStock = await smart('In stock', { match: 'all', rules: [{ field: 'in_stock', value: true }] });
    const p = await item(rig, shop, 1000n, 2);
    expect(await members(inStock.id)).toContain(p.productId);
    await rig.catalog.setStock(shop.owner, { variantId: p.variantId, available: 0 });
    expect(await members(inStock.id)).not.toContain(p.productId);
    await rig.catalog.setStock(shop.owner, { variantId: p.variantId, available: 5 });
    expect(await members(inStock.id)).toContain(p.productId);
  });

  it('follows a custom field of the product', async () => {
    const parent = await rig.catalog.createCollection(shop.owner, { titleEn: 'Fields holder' });
    const def = await rig.catalog.createFieldDef(shop.owner, parent.id, { key: 'organic', nameAr: 'عضوي', nameEn: 'Organic', type: 'boolean' });
    const organic = await smart('Organic', { match: 'all', rules: [{ field: 'custom', def: def.id, op: 'eq', value: true }] });
    const p = await item(rig, shop, 1000n);
    await rig.catalog.setFieldValues(shop.owner, p.productId, [{ defId: def.id, value: true }]);
    expect(await members(organic.id)).toEqual([p.productId]);
    await rig.catalog.setFieldValues(shop.owner, p.productId, [{ defId: def.id, value: false }]);
    expect(await members(organic.id)).toEqual([]);
  });

  it('rebuilds when its conditions change, and a hand-made list is refused on it', async () => {
    const p = await item(rig, shop, 1000n);
    await rig.catalog.updateProduct(shop.owner, p.productId, { tags: ['rebuild-a'] });
    const coll = await smart('Rebuild', { match: 'all', rules: [{ field: 'tag', value: 'rebuild-a' }] });
    expect(await members(coll.id)).toEqual([p.productId]);
    await rig.catalog.updateCollection(shop.owner, coll.id, { conditions: { match: 'all', rules: [{ field: 'tag', value: 'rebuild-b' }] } });
    expect(await members(coll.id)).toEqual([]);
    expect(await refusal(rig.catalog.setCollectionProducts(shop.owner, coll.id, [p.productId]))).toMatchObject({ code: 'catalog.collection_is_smart' });
  });

  it('refuses conditions that are not conditions', async () => {
    for (const conditions of [undefined, null, { match: 'all', rules: [] }, { match: 'some', rules: [{ field: 'tag', value: 'x' }] }, { match: 'all', rules: [{ field: 'colour', value: 'x' }] }, { match: 'all', rules: [{ field: 'price', op: 'gte', value: '-3' }] }]) {
      expect(await refusal(smart('Bad', conditions))).toMatchObject({ code: 'catalog.conditions_invalid' });
    }
  });
});
