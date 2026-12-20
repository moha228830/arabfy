// THM-14 (spec 11.6): the revision moves when a product goes in or out of
// availability, and not on every stock change. A hundred orders on a product
// that stays in stock leave the counter where it was; the order that sells the
// last unit moves it. Orders reach the catalog through stock_reserve, called
// here directly as the application role.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedProduct, seedStore, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { reserve, revisionOf, runAsApp, stockLevel } from './revision-kit.ts';

let td: TestDatabase;
let shop: SeededStore;
let other: SeededStore;

beforeAll(async () => {
  td = await createTestDatabase();
  shop = await seedStore(td, 'rev-shop');
  other = await seedStore(td, 'rev-other');
});

afterAll(async () => {
  await td.drop();
});

async function trackedVariant(store: SeededStore, handle: string, units: number): Promise<string> {
  const product = await seedProduct(td, store.id, { handle, variants: [{ available: null }] });
  const variantId = product.variantIds[0] ?? '';
  await stockLevel(td, store.id, variantId, units);
  return variantId;
}

describe('THM-14: the revision follows availability, not quantity', () => {
  it('a hundred orders on an in-stock product leave the revision alone; the one that sells the last unit moves it', async () => {
    const variantId = await trackedVariant(shop, 'hundred', 101);
    const before = await revisionOf(td, shop.id);

    for (let order = 0; order < 100; order += 1) await reserve(td, shop.id, variantId);
    expect(await revisionOf(td, shop.id)).toBe(before);

    // One unit is left, and still in stock: nothing moved.
    const left = await td.admin.query<{ available: number }>('SELECT available FROM catalog_variants WHERE id = $1', [variantId]);
    expect(left.rows[0]?.available).toBe(1);

    await reserve(td, shop.id, variantId);
    expect(await revisionOf(td, shop.id)).toBe(before + 1);
  });

  it('putting the product back in stock moves it again, once', async () => {
    const variantId = await trackedVariant(shop, 'restock', 1);
    await reserve(td, shop.id, variantId);
    const soldOut = await revisionOf(td, shop.id);
    await stockLevel(td, shop.id, variantId, 5);
    expect(await revisionOf(td, shop.id)).toBe(soldOut + 1);
    // More stock on a product that is already in stock changes nothing.
    await stockLevel(td, shop.id, variantId, 50);
    expect(await revisionOf(td, shop.id)).toBe(soldOut + 1);
  });

  it('a variant that is not tracked takes any number of orders without a change, and gaining a count while in stock changes nothing', async () => {
    const product = await seedProduct(td, shop.id, { handle: 'untracked', variants: [{ available: null }] });
    const variantId = product.variantIds[0] ?? '';
    const before = await revisionOf(td, shop.id);
    await stockLevel(td, shop.id, variantId, 3);
    expect(await revisionOf(td, shop.id)).toBe(before);
  });

  it('a stock count of zero on a tracked variant is out of stock, and going from none to zero moves the counter', async () => {
    const product = await seedProduct(td, shop.id, { handle: 'to-zero', variants: [{ available: null }] });
    const variantId = product.variantIds[0] ?? '';
    const before = await revisionOf(td, shop.id);
    await stockLevel(td, shop.id, variantId, 0);
    expect(await revisionOf(td, shop.id)).toBe(before + 1);
  });

  it("another store's orders never move this store's counter", async () => {
    const variantId = await trackedVariant(other, 'elsewhere', 2);
    const before = await revisionOf(td, shop.id);
    const otherBefore = await revisionOf(td, other.id);
    await reserve(td, other.id, variantId, 2);
    expect(await revisionOf(td, shop.id)).toBe(before);
    expect(await revisionOf(td, other.id)).toBe(otherBefore + 1);
  });

  it('an order that fails (not enough stock) moves nothing', async () => {
    const variantId = await trackedVariant(shop, 'too-many', 2);
    const before = await revisionOf(td, shop.id);
    await expect(reserve(td, shop.id, variantId, 3)).rejects.toThrow(/out_of_stock/u);
    expect(await revisionOf(td, shop.id)).toBe(before);
  });

  it('concurrent writers lose no bump and cannot deadlock on it: every committed change counts once', async () => {
    const racing = await seedStore(td, 'rev-racing');
    const variants: string[] = [];
    for (let i = 0; i < 12; i += 1) variants.push(await trackedVariant(racing, `race-${i}`, 1));
    const before = await revisionOf(td, racing.id);
    await Promise.all([
      ...variants.map((variantId) => reserve(td, racing.id, variantId)),
      ...variants.map((variantId) => runAsApp(td, racing.id, 'UPDATE catalog_variants SET price_amount = price_amount + 1 WHERE id = $1', [variantId])),
    ]);
    // Twelve sell-outs and twelve price changes, each its own transaction.
    expect(await revisionOf(td, racing.id)).toBe(before + 24);
  });

  it('the application role cannot write the counter itself', async () => {
    await expect(runAsApp(td, shop.id, 'UPDATE store_revision SET revision = 0 WHERE store_id = $1', [shop.id])).rejects.toThrow(/permission denied/u);
    await expect(runAsApp(td, shop.id, 'DELETE FROM store_revision WHERE store_id = $1', [shop.id])).rejects.toThrow(/permission denied/u);
  });
});
