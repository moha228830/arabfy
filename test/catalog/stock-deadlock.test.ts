// CAT-4: two orders that name the same two variants in opposite orders (A then
// B, and B then A), at the same moment, both finish: stock rows are always
// locked in the order of the variant id, whatever order the order names them.
//
// A control proves the test can see a deadlock at all: the same crossing run
// through a function that locks in the order given (with a pause between the two
// locks so both transactions hold their first) does deadlock.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCatalogRig, makeShop, productWithVariants, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;
let a: string;
let b: string;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
  const product = await productWithVariants(rig, shop, [{ nameEn: 'Size', valuesEn: ['A', 'B'] }]);
  const [first, second] = product.variants;
  if (first === undefined || second === undefined) throw new Error('two variants expected');
  [a, b] = first.id < second.id ? [first.id, second.id] : [second.id, first.id];
  await rig.catalog.setStock(shop.owner, { variantId: a, available: 1000 });
  await rig.catalog.setStock(shop.owner, { variantId: b, available: 1000 });
});

afterAll(async () => {
  await rig.stores.td.drop();
});

describe('CAT-4: crossing orders', () => {
  it('finish without a deadlock, over many rounds', async () => {
    for (let round = 0; round < 40; round += 1) {
      const results = await Promise.allSettled([
        rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId: a, quantity: 1 }, { variantId: b, quantity: 1 }] }),
        rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId: b, quantity: 1 }, { variantId: a, quantity: 1 }] }),
        rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId: b, quantity: 1 }, { variantId: a, quantity: 1 }] }),
        rig.catalog.reserveStock(shop.owner, { orderId: randomUUID(), lines: [{ variantId: a, quantity: 1 }, { variantId: b, quantity: 1 }] }),
      ]);
      expect(results.map((r) => r.status), `round ${round}`).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
    }
  });

  it('counts a variant named twice in one order once, summed', async () => {
    const orderId = randomUUID();
    const before = await levelNow(a);
    await rig.catalog.reserveStock(shop.owner, { orderId, lines: [{ variantId: a, quantity: 2 }, { variantId: a, quantity: 3 }] });
    expect(await levelNow(a)).toBe(before - 5);
  });

  it('the control: locking in the order given does deadlock the same crossing', async () => {
    await rig.stores.td.asMigrator(`
      CREATE FUNCTION stock_reserve_unsorted(p_first uuid, p_second uuid) RETURNS void
      LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM 1 FROM catalog_variants WHERE id = p_first FOR NO KEY UPDATE;
        PERFORM pg_sleep(0.3);
        PERFORM 1 FROM catalog_variants WHERE id = p_second FOR NO KEY UPDATE;
      END
      $$;
      GRANT EXECUTE ON FUNCTION stock_reserve_unsorted(uuid, uuid) TO arabfy_app;
    `);
    const pool = rig.stores.td.rawPool('arabfy_app', 2);
    const run = async (first: string, second: string): Promise<string> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.store_id', $1, true)", [shop.storeId]);
        await client.query('SELECT stock_reserve_unsorted($1, $2)', [first, second]);
        await client.query('COMMIT');
        return 'ok';
      } catch (error) {
        await client.query('ROLLBACK');
        return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'other';
      } finally {
        client.release();
      }
    };
    const codes = await Promise.all([run(a, b), run(b, a)]);
    expect(codes.toSorted()).toEqual(['40P01', 'ok']);
  });
});

async function levelNow(variantId: string): Promise<number> {
  const r = await rig.stores.td.admin.query<{ available: number }>('SELECT available FROM inventory_levels WHERE variant_id = $1', [variantId]);
  return r.rows[0]?.available ?? Number.NaN;
}
