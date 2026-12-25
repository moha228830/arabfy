// CAT-3: two orders at the same moment for the last unit: one wins, the other is
// told the product is out, and the stock never goes below zero. The contenders
// are real concurrent transactions on separate connections, many rounds over.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createCatalogRig, defaultLocationId, levelOf, makeShop, productWithVariants, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

async function variantWithStock(available: number): Promise<string> {
  const product = await productWithVariants(rig, shop, [{ nameEn: 'Size', valuesEn: ['One'] }]);
  const variant = product.variants[0];
  if (variant === undefined) throw new Error('no variant');
  await rig.catalog.setStock(shop.owner, { variantId: variant.id, available });
  return variant.id;
}

async function outcome(promise: Promise<unknown>): Promise<'won' | 'out_of_stock'> {
  try {
    await promise;
    return 'won';
  } catch (error) {
    if (error instanceof AppError && error.code === 'catalog.out_of_stock') return 'out_of_stock';
    throw error;
  }
}

describe('CAT-3: the last unit', () => {
  it('goes to exactly one of two simultaneous orders, over many rounds', async () => {
    for (let round = 0; round < 25; round += 1) {
      const variantId = await variantWithStock(1);
      const results = await Promise.all([
        outcome(rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId, quantity: 1 }] })),
        outcome(rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId, quantity: 1 }] })),
      ]);
      expect(results.toSorted(), `round ${round}`).toEqual(['out_of_stock', 'won']);
      expect(await levelOf(rig, variantId)).toBe(0);
    }
  });

  it('lets exactly N of many orders win when N units are left, and the stock ends at zero', async () => {
    const variantId = await variantWithStock(3);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => outcome(rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId, quantity: 1 }] }))),
    );
    expect(results.filter((r) => r === 'won')).toHaveLength(3);
    expect(results.filter((r) => r === 'out_of_stock')).toHaveLength(5);
    expect(await levelOf(rig, variantId)).toBe(0);
  });

  it('is refused whole: an order that cannot have all its lines takes none of them', async () => {
    const plenty = await variantWithStock(5);
    const none = await variantWithStock(0);
    const orderId = randomUUID();
    await expect(
      rig.catalog.reserveStock(shop.owner, { orderId, lines: [{ variantId: plenty, quantity: 2 }, { variantId: none, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'catalog.out_of_stock' });
    expect(await levelOf(rig, plenty)).toBe(5);
    const moved = await rig.stores.td.admin.query('SELECT 1 FROM inventory_movements WHERE order_id = $1', [orderId]);
    expect(moved.rowCount).toBe(0);
  });

  it('names the variant that ran out', async () => {
    const variantId = await variantWithStock(1);
    await expect(rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId, quantity: 2 }] })).rejects.toMatchObject({
      code: 'catalog.out_of_stock',
      details: { variantId },
    });
  });

  it('never lets the table hold a negative level, whatever wrote to it', async () => {
    const variantId = await variantWithStock(1);
    await expect(rig.stores.td.admin.query('UPDATE inventory_levels SET available = -1 WHERE variant_id = $1', [variantId])).rejects.toThrow(/inventory_levels_available_check/);
  });

  it('does not limit a variant whose stock is not tracked', async () => {
    const product = await productWithVariants(rig, shop, [{ nameEn: 'Size', valuesEn: ['Free'] }]);
    const variant = product.variants[0];
    if (variant === undefined) throw new Error('no variant');
    await rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId: variant.id, quantity: 1000 }] });
    expect(await levelOf(rig, variant.id)).toBeUndefined();
  });
});

describe('release: the return happens once', () => {
  it('gives back what the order took, to the place it took it, and a second release changes nothing', async () => {
    const variantId = await variantWithStock(4);
    const orderId = randomUUID();
    await rig.catalog.reserveStock(shop.owner, { orderId, lines: [{ variantId, quantity: 3 }] });
    expect(await levelOf(rig, variantId)).toBe(1);
    await rig.catalog.releaseStock(shop.owner, { orderId });
    expect(await levelOf(rig, variantId)).toBe(4);
    await rig.catalog.releaseStock(shop.owner, { orderId });
    expect(await levelOf(rig, variantId)).toBe(4);
  });

  it('two simultaneous releases of one order give back once', async () => {
    const variantId = await variantWithStock(4);
    const orderId = randomUUID();
    await rig.catalog.reserveStock(shop.owner, { orderId, lines: [{ variantId, quantity: 4 }] });
    await Promise.all([rig.catalog.releaseStock(shop.owner, { orderId }), rig.catalog.releaseStock(shop.owner, { orderId })]);
    expect(await levelOf(rig, variantId)).toBe(4);
  });

  it('refuses to reserve one order twice, and the movements are append-only', async () => {
    const variantId = await variantWithStock(4);
    const orderId = randomUUID();
    await rig.catalog.reserveStock(shop.owner, { orderId, lines: [{ variantId, quantity: 1 }] });
    await expect(rig.catalog.reserveStock(shop.owner, { orderId, lines: [{ variantId, quantity: 1 }] })).rejects.toMatchObject({ code: 'catalog.already_reserved' });
    expect(await levelOf(rig, variantId)).toBe(3);
    const app = rig.stores.td.rawPool('arabfy_app');
    const client = await app.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [shop.storeId]);
      await expect(client.query('UPDATE inventory_movements SET delta = 0')).rejects.toThrow(/permission denied/);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [shop.storeId]);
      await expect(client.query('DELETE FROM inventory_movements')).rejects.toThrow(/permission denied/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('inventory.low', () => {
  it('is written when stock falls to or below the threshold, once, and not again while it stays below', async () => {
    const variantId = await variantWithStock(5);
    await rig.catalog.setStock(shop.owner, { variantId, available: 5, lowThreshold: 2 });
    const count = async () =>
      Number(
        (await rig.stores.td.admin.query<{ n: string }>(`SELECT count(*) AS n FROM outbox_events WHERE store_id = $1 AND type = 'inventory.low' AND payload->>'variantId' = $2`, [shop.storeId, variantId])).rows[0]?.n,
      );
    await rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId, quantity: 2 }] });
    expect(await count()).toBe(0);
    await rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId, quantity: 1 }] });
    expect(await count()).toBe(1);
    await rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId, quantity: 1 }] });
    expect(await count()).toBe(1);
    const event = await rig.stores.td.admin.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM outbox_events WHERE type = 'inventory.low' AND payload->>'variantId' = $1`, [variantId]);
    expect(event.rows[0]?.payload).toMatchObject({ variantId, available: 2, threshold: 2, locationId: await defaultLocationId(rig, shop) });
  });
});

async function seen(variantId: string): Promise<{ version: number; available: number }> {
  const level = (await rig.catalog.getStock(shop.owner, variantId)).levels[0];
  if (level === undefined) throw new Error('no level');
  return { version: level.version, available: level.available };
}

describe('CAT-10: adjusting by a difference and the version the panel saw', () => {
  it('refuses a stale version with 409 and keeps the sale that happened in between', async () => {
    const variantId = await variantWithStock(50);
    const opened = await seen(variantId);
    await rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId, quantity: 1 }] });

    const attempt = rig.catalog.adjustStock(shop.owner, { variantId, delta: 5, expectedVersion: opened.version });
    await expect(attempt).rejects.toMatchObject({ kind: 'conflict', code: 'catalog.stock_stale' });
    expect(await levelOf(rig, variantId)).toBe(49);
  });

  it('adds a difference to a current version: the sale and the delivery both count', async () => {
    const variantId = await variantWithStock(50);
    const opened = await seen(variantId);
    await rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId, quantity: 1 }] });
    const reloaded = await seen(variantId);
    expect(reloaded.available).toBe(49);

    const view = await rig.catalog.adjustStock(shop.owner, { variantId, delta: 5, expectedVersion: reloaded.version });
    expect(view.total).toBe(54);
    expect(await levelOf(rig, variantId)).toBe(54);
    expect(opened.version).toBeLessThan(reloaded.version);
    const moves = await rig.stores.td.admin.query<{ reason: string; delta: number }>("SELECT reason, delta FROM inventory_movements WHERE variant_id = $1 AND reason = 'adjust'", [variantId]);
    expect(moves.rows).toEqual([{ reason: 'adjust', delta: 5 }]);
  });

  it('lets only one of two panels that saw the same version win', async () => {
    const variantId = await variantWithStock(10);
    const { version } = await seen(variantId);
    const results = await Promise.allSettled([
      rig.catalog.adjustStock(shop.owner, { variantId, delta: 3, expectedVersion: version }),
      rig.catalog.adjustStock(shop.owner, { variantId, delta: 3, expectedVersion: version }),
    ]);
    expect(results.map((r) => r.status).toSorted()).toEqual(['fulfilled', 'rejected']);
    expect(await levelOf(rig, variantId)).toBe(13);
  });

  it('never takes the count below zero, and refuses a variant with no count yet', async () => {
    const variantId = await variantWithStock(2);
    const { version } = await seen(variantId);
    await expect(rig.catalog.adjustStock(shop.owner, { variantId, delta: -3, expectedVersion: version })).rejects.toMatchObject({ code: 'catalog.stock_invalid' });
    expect(await levelOf(rig, variantId)).toBe(2);

    const product = await productWithVariants(rig, shop, [{ nameEn: 'Size', valuesEn: ['Fresh'] }]);
    const fresh = product.variants[0]?.id ?? '';
    await expect(rig.catalog.adjustStock(shop.owner, { variantId: fresh, delta: 1, expectedVersion: 1 })).rejects.toMatchObject({ code: 'catalog.stock_stale' });
  });
});
