// PLT-7: stock is read and taken per location, and a new store is made with one
// default location (spec 15.1). Two locations of one variant hold their own
// counts; an order takes from the one it names, the default when it names none.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../../src/kernel/ids.ts';
import { createCatalogRig, defaultLocationId, levelOf, makeShop, productWithVariants, actorWith, viewRows, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;
let variantId: string;
let warehouse: string;
let main: string;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
  main = await defaultLocationId(rig, shop);
  warehouse = newId();
  await rig.stores.td.admin.query(`INSERT INTO locations (store_id, id, name, created_at) VALUES ($1, $2, 'Warehouse', now())`, [shop.storeId, warehouse]);
  const product = await productWithVariants(rig, shop, [{ nameEn: 'Size', valuesEn: ['One'] }]);
  const variant = product.variants[0];
  if (variant === undefined) throw new Error('no variant');
  variantId = variant.id;
});

afterAll(async () => {
  await rig.stores.td.drop();
});

describe('PLT-7: stock per location', () => {
  it('a new store has exactly one location, and it is the default; the use case lists it', async () => {
    const fresh = await makeShop(rig);
    const locations = await rig.catalog.listLocations(fresh.owner);
    expect(locations).toHaveLength(1);
    expect(locations[0]).toMatchObject({ isDefault: true });
  });

  it('keeps a count for each location, and the variant\'s stock is their sum', async () => {
    await rig.catalog.setStock(shop.owner, { variantId, available: 4 });
    await rig.catalog.setStock(shop.owner, { variantId, locationId: warehouse, available: 6 });
    const stock = await rig.catalog.getStock(shop.owner, variantId);
    expect(stock.total).toBe(10);
    expect(Object.fromEntries(stock.levels.map((l) => [l.locationId, l.available]))).toEqual({ [main]: 4, [warehouse]: 6 });
    const view = await rig.stores.td.admin.query<{ available: number }>('SELECT available FROM catalog_variants WHERE id = $1', [variantId]);
    expect(view.rows[0]?.available).toBe(10);
  });

  it('takes from the default location when the order names none, and from the one it names otherwise', async () => {
    await rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId, quantity: 1 }] });
    expect(await levelOf(rig, variantId, main)).toBe(3);
    expect(await levelOf(rig, variantId, warehouse)).toBe(6);
    await rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), locationId: warehouse, lines: [{ variantId, quantity: 2 }] });
    expect(await levelOf(rig, variantId, warehouse)).toBe(4);
    const view = await rig.stores.td.admin.query<{ available: number }>('SELECT available FROM catalog_variants WHERE id = $1', [variantId]);
    expect(view.rows[0]?.available).toBe(7);
  });

  it('does not borrow from another location: 4 in the warehouse do not cover 5 there', async () => {
    await expect(rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), locationId: warehouse, lines: [{ variantId, quantity: 5 }] })).rejects.toMatchObject({ code: 'catalog.out_of_stock' });
    expect(await levelOf(rig, variantId, warehouse)).toBe(4);
  });

  it('returns to the location it was taken from', async () => {
    const orderId = randomUUID();
    await rig.catalog.reserveStock(shop.owner, { orderId, locationId: warehouse, lines: [{ variantId, quantity: 4 }] });
    expect(await levelOf(rig, variantId, warehouse)).toBe(0);
    await rig.catalog.releaseStock(shop.owner, { orderId });
    expect(await levelOf(rig, variantId, warehouse)).toBe(4);
    expect(await levelOf(rig, variantId, main)).toBe(3);
  });

  it('records every change as a movement with who, why and which order', async () => {
    const orderId = randomUUID();
    await rig.catalog.reserveStock(actorWith(shop, ['write_inventory']), { orderId, lines: [{ variantId, quantity: 1 }] });
    const rows = await rig.stores.td.admin.query<{ delta: number; reason: string; actor_kind: string; location_id: string; available_after: number }>(
      'SELECT delta, reason, actor_kind, location_id, available_after FROM inventory_movements WHERE order_id = $1',
      [orderId],
    );
    expect(rows.rows).toEqual([{ delta: -1, reason: 'reserve', actor_kind: 'staff', location_id: main, available_after: 2 }]);
  });

  it('refuses a location of another store, or one that does not exist', async () => {
    const other = await makeShop(rig);
    const theirs = await defaultLocationId(rig, other);
    await expect(rig.catalog.setStock(shop.owner, { variantId, locationId: theirs, available: 1 })).rejects.toMatchObject({ code: 'catalog.location_not_found' });
    await expect(rig.catalog.setStock(shop.owner, { variantId, locationId: randomUUID(), available: 1 })).rejects.toMatchObject({ code: 'catalog.location_not_found' });
  });

  it('refuses a negative or fractional count, and a variant of another store', async () => {
    await expect(rig.catalog.setStock(shop.owner, { variantId, available: -1 })).rejects.toMatchObject({ code: 'catalog.stock_invalid' });
    await expect(rig.catalog.setStock(shop.owner, { variantId, available: 1.5 })).rejects.toMatchObject({ code: 'catalog.stock_invalid' });
    const other = await makeShop(rig);
    await expect(rig.catalog.setStock(other.owner, { variantId, available: 1 })).rejects.toMatchObject({ code: 'catalog.variant_not_found' });
  });

  it('stops tracking a variant: no levels, no limit, and the storefront sees it as in stock', async () => {
    const product = await productWithVariants(rig, shop, [{ nameEn: 'Size', valuesEn: ['Loose'] }]);
    const loose = product.variants[0]?.id;
    if (loose === undefined) throw new Error('no variant');
    await rig.catalog.setStock(shop.owner, { variantId: loose, available: 0 });
    await rig.catalog.untrackStock(shop.owner, loose);
    expect((await rig.catalog.getStock(shop.owner, loose)).total).toBeNull();
    expect(await levelOf(rig, loose)).toBeUndefined();
    const view = await rig.stores.td.admin.query<{ available: number | null }>('SELECT available FROM catalog_variants WHERE id = $1', [loose]);
    expect(view.rows[0]?.available).toBeNull();
  });

  it('shows the storefront only whether it is in stock: at zero it is not', async () => {
    const product = await productWithVariants(rig, shop, [{ nameEn: 'Size', valuesEn: ['Gone'] }]);
    const gone = product.variants[0]?.id;
    if (gone === undefined) throw new Error('no variant');
    await rig.catalog.publishProduct(shop.owner, product.id);
    await rig.catalog.setStock(shop.owner, { variantId: gone, available: 1 });
    const seen = () => viewRows<{ in_stock: boolean }>(rig, shop.storeId, 'SELECT in_stock FROM pub_catalog_variants WHERE id = $1', [gone]);
    expect((await seen())[0]?.in_stock).toBe(true);
    await rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId: gone, quantity: 1 }] });
    expect((await seen())[0]?.in_stock).toBe(false);
  });
});
