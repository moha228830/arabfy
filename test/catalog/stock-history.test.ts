// CAT-24: every stock movement carries a reason and is listed on the variant's history (spec 18.5): newest first, with
// who made it, what order it belongs to, and the count after. The database refuses a movement with no reason.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { actorWith, createCatalogRig, makeShop, orderFor, type CatalogRig, type Shop } from './kit.ts';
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

describe('CAT-24: stock history', () => {
  it('lists each kind of movement with its reason, newest first, with the count after and who made it', async () => {
    const made = await item(rig, shop, 1000n, 10);
    const orderId = await orderFor(rig, shop, made.productId, made.variantId);
    rig.stores.clock.advance(1000);
    const level = (await rig.catalog.getStock(shop.owner, made.variantId)).levels[0];
    if (level === undefined) throw new Error('no level');
    await rig.catalog.adjustStock(shop.owner, { variantId: made.variantId, delta: -3, expectedVersion: level.version });
    rig.stores.clock.advance(1000);
    await rig.catalog.reserveStock(shop.owner, { orderId, lines: [{ variantId: made.variantId, quantity: 2 }] });
    rig.stores.clock.advance(1000);
    await rig.catalog.releaseStock(shop.owner, { orderId });
    rig.stores.clock.advance(1000);
    await rig.catalog.untrackStock(shop.owner, made.variantId);

    const page = await rig.catalog.listStockMovements(shop.owner, made.variantId, {});
    expect(page.items.map((m) => m.reason)).toEqual(['untrack', 'release', 'reserve', 'adjust', 'set']);
    expect(page.items.map((m) => m.delta)).toEqual([expect.any(Number), 2, -2, -3, 10]);
    expect(page.items.map((m) => m.availableAfter).slice(1)).toEqual([7, 5, 7, 10]);
    expect(page.items.every((m) => m.actorKind !== '' && m.actorId !== '')).toBe(true);
    const reserved = page.items.find((m) => m.reason === 'reserve');
    expect(reserved?.orderId).toBe(orderId);
    expect(reserved?.orderNumber).toBeGreaterThan(1000);
    expect(page.items.find((m) => m.reason === 'set')?.orderId).toBeNull();
    expect(page.next).toBeNull();
  });

  it('pages: a page of two says where the next starts, and the pages together are the whole history without overlap', async () => {
    const made = await item(rig, shop, 1000n, 1);
    for (const available of [2, 3, 4, 5]) {
      rig.stores.clock.advance(1000);
      await rig.catalog.setStock(shop.owner, { variantId: made.variantId, available });
    }
    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const page = await rig.catalog.listStockMovements(shop.owner, made.variantId, { limit: 2, ...(after === undefined ? {} : { after }) });
      seen.push(...page.items.map((m) => m.id));
      after = page.next ?? undefined;
      pages += 1;
    } while (after !== undefined);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(pages).toBe(3);
  });

  it('is read with the inventory scope, and is the store\'s own', async () => {
    const made = await item(rig, shop, 1000n, 4);
    const noScope = actorWith(shop, ['read_products']);
    const denied = await rig.catalog.listStockMovements(noScope, made.variantId, {}).then(() => undefined, (e: unknown) => e);
    expect(denied).toBeInstanceOf(AppError);
    expect(denied).toMatchObject({ kind: 'forbidden' });
    const other = await makeShop(rig);
    expect((await rig.catalog.listStockMovements(other.owner, made.variantId, {})).items).toEqual([]);
    const bad = await rig.catalog.listStockMovements(shop.owner, 'not-an-id', {}).then(() => undefined, (e: unknown) => e);
    expect(bad).toMatchObject({ kind: 'not_found' });
  });

  it('refuses, in the database, a movement with no reason or with a reason nobody knows', async () => {
    const made = await item(rig, shop, 1000n, 4);
    const insert = (reason: string | null) => rig.stores.td.admin.query(
      `INSERT INTO inventory_movements (store_id, variant_id, location_id, delta, available_after, reason, actor_kind, actor_id, created_at)
       SELECT $1, $2, location_id, 1, 5, $3, 'staff', 'x', now() FROM inventory_levels WHERE variant_id = $2 LIMIT 1`,
      [shop.storeId, made.variantId, reason],
    );
    await expect(insert(null)).rejects.toThrow(/reason/u);
    await expect(insert('whim')).rejects.toThrow(/reason/u);
    await expect(insert('adjust')).resolves.toBeDefined();
  });

  it('writes a movement for every way the count changes, so none is silent: the history sums to the count', async () => {
    const made = await item(rig, shop, 1000n, 6);
    const level = (await rig.catalog.getStock(shop.owner, made.variantId)).levels[0];
    if (level === undefined) throw new Error('no level');
    await rig.catalog.adjustStock(shop.owner, { variantId: made.variantId, delta: 4, expectedVersion: level.version });
    rig.stores.clock.advance(1000);
    await rig.catalog.setStock(shop.owner, { variantId: made.variantId, available: 3 });
    const page = await rig.catalog.listStockMovements(shop.owner, made.variantId, {});
    expect(page.items[0]?.availableAfter).toBe(3);
    const stock = await rig.catalog.getStock(shop.owner, made.variantId);
    expect(page.items[0]?.availableAfter).toBe(stock.levels.reduce((n, l) => n + l.available, 0));
  });
});
