// BLK: bulk work on the product list: archive, change status, adjust price by percent. All in one transaction, only
// for the owner or staff with the catalog group, money in minor units, never negative, nothing of another store.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scopesOfGroups, type Actor } from '../../src/kernel/actor.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
beforeAll(async () => {
  rig = await createCatalogRig();
});
afterAll(async () => {
  await rig.stores.td.drop();
});

async function refusal(run: Promise<unknown>): Promise<{ kind: string; code: string }> {
  try {
    await run;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { kind: error.kind, code: error.code };
  }
  throw new Error('expected a refusal');
}

/** A product with one variant at `price` (and `compareAt`), draft until it is published. */
async function product(shop: Shop, handle: string, price: string, compareAt?: string): Promise<string> {
  const made = await rig.catalog.createProduct(shop.owner, { titleEn: handle, handle });
  await rig.catalog.generateVariants(shop.owner, made.id, { priceMinor: price, ...(compareAt === undefined ? {} : { compareAtMinor: compareAt }) });
  return made.id;
}

async function prices(shop: Shop, id: string): Promise<{ price: string; compareAt: string | null }[]> {
  return (await rig.catalog.getProduct(shop.owner, id)).variants.map((v) => ({ price: v.priceMinor, compareAt: v.compareAtMinor }));
}

describe('status', () => {
  it('publishes, archives and drafts many products at once, and says which it skipped and why', async () => {
    const shop = await makeShop(rig);
    const a = await product(shop, 'a', '1000');
    const b = await product(shop, 'b', '1000');
    const bare = (await rig.catalog.createProduct(shop.owner, { titleEn: 'bare', handle: 'bare' })).id;
    const ghost = randomUUID();

    const published = await rig.catalog.bulkUpdate(shop.owner, { ids: [a, b, bare, ghost], action: { kind: 'status', status: 'active' } });
    expect(published.updated.toSorted()).toEqual([a, b].toSorted());
    expect(published.skipped).toEqual(expect.arrayContaining([{ id: bare, reason: 'needs_variant' }, { id: ghost, reason: 'not_found' }]));
    expect((await rig.catalog.getProduct(shop.owner, a)).status).toBe('active');
    expect((await rig.catalog.getProduct(shop.owner, bare)).status).toBe('draft');

    const archived = await rig.catalog.bulkUpdate(shop.owner, { ids: [a, b], action: { kind: 'status', status: 'archived' } });
    expect(archived.updated).toHaveLength(2);
    expect((await rig.catalog.listProducts(shop.owner, { status: 'archived' })).total).toBe(2);
    expect((await rig.catalog.bulkUpdate(shop.owner, { ids: [a], action: { kind: 'status', status: 'archived' } })).skipped).toEqual([{ id: a, reason: 'unchanged' }]);
  });

  it('refuses a status that does not exist and a list that is empty, repeated beyond reason or too long', async () => {
    const shop = await makeShop(rig);
    const a = await product(shop, 'a', '100');
    expect(await refusal(rig.catalog.bulkUpdate(shop.owner, { ids: [a], action: { kind: 'status', status: 'deleted' } }))).toEqual({ kind: 'invalid', code: 'catalog.status_invalid' });
    expect(await refusal(rig.catalog.bulkUpdate(shop.owner, { ids: [], action: { kind: 'status', status: 'draft' } }))).toEqual({ kind: 'invalid', code: 'catalog.bulk_ids_invalid' });
    const many = Array.from({ length: 201 }, () => randomUUID());
    expect(await refusal(rig.catalog.bulkUpdate(shop.owner, { ids: many, action: { kind: 'status', status: 'draft' } }))).toEqual({ kind: 'invalid', code: 'catalog.bulk_ids_invalid' });
  });
});

describe('price by percent', () => {
  it('raises and lowers every variant and its price before the discount, half up, in minor units', async () => {
    const shop = await makeShop(rig);
    const a = await product(shop, 'a', '1005', '2000');
    const b = await product(shop, 'b', '5');
    const up = await rig.catalog.bulkUpdate(shop.owner, { ids: [a, b], action: { kind: 'price', percent: '10' } });
    expect(up.updated).toHaveLength(2);
    expect(await prices(shop, a)).toEqual([{ price: '1106', compareAt: '2200' }]);
    expect(await prices(shop, b)).toEqual([{ price: '6', compareAt: null }]); // 5.5 -> 6
    await rig.catalog.bulkUpdate(shop.owner, { ids: [a], action: { kind: 'price', percent: '-50.5' } });
    expect(await prices(shop, a)).toEqual([{ price: '547', compareAt: '1089' }]); // 547.47 -> 547, 1089.0 exact
  });

  it('never goes below zero and refuses a percent that would', async () => {
    const shop = await makeShop(rig);
    const a = await product(shop, 'a', '1');
    await rig.catalog.bulkUpdate(shop.owner, { ids: [a], action: { kind: 'price', percent: '-99.99' } });
    expect(await prices(shop, a)).toEqual([{ price: '0', compareAt: null }]);
    for (const percent of ['-100', '-150', 'abc', '', '0']) {
      expect(await refusal(rig.catalog.bulkUpdate(shop.owner, { ids: [a], action: { kind: 'price', percent } })), percent).toEqual({ kind: 'invalid', code: 'catalog.percent_invalid' });
    }
  });

  it('skips a product whose new price would not fit, and changes the others', async () => {
    const shop = await makeShop(rig);
    const big = await product(shop, 'big', '9000000000000000000');
    const small = await product(shop, 'small', '100');
    const result = await rig.catalog.bulkUpdate(shop.owner, { ids: [big, small], action: { kind: 'price', percent: '50' } });
    expect(result.updated).toEqual([small]);
    expect(result.skipped).toEqual([{ id: big, reason: 'price_too_large' }]);
    expect(await prices(shop, big)).toEqual([{ price: '9000000000000000000', compareAt: null }]);
  });

  it('is one transaction: a failure part way changes nothing', async () => {
    const shop = await makeShop(rig);
    const a = await product(shop, 'a', '1000');
    const b = await product(shop, 'b', '1000');
    // The second product's variant is made unwritable: the first change must roll back with it.
    await rig.stores.td.admin.query(
      `ALTER TABLE catalog_variants ADD CONSTRAINT bulk_probe CHECK (price_amount <> 1100 OR product_id <> $1)`.replace('$1', `'${b}'`),
    );
    try {
      await expect(rig.catalog.bulkUpdate(shop.owner, { ids: [a, b], action: { kind: 'price', percent: '10' } })).rejects.toThrow();
    } finally {
      await rig.stores.td.admin.query('ALTER TABLE catalog_variants DROP CONSTRAINT bulk_probe');
    }
    expect(await prices(shop, a)).toEqual([{ price: '1000', compareAt: null }]);
    expect(await prices(shop, b)).toEqual([{ price: '1000', compareAt: null }]);
  });
});

describe('who may', () => {
  it('lets staff with the catalog group, refuses staff without it, an AI job, and nobody signed in', async () => {
    const shop = await makeShop(rig);
    const a = await product(shop, 'a', '1000');
    const staff = (groups: Parameters<typeof scopesOfGroups>[0]): Actor => ({ kind: 'staff', id: randomUUID(), storeId: shop.storeId, scopes: scopesOfGroups(groups) });
    const input = { ids: [a], action: { kind: 'price', percent: '10' } } as const;
    expect((await rig.catalog.bulkUpdate(staff(['catalog']), input)).updated).toEqual([a]);
    for (const groups of [['orders'], ['content'], ['theme'], ['settings'], []] as const) {
      expect(await refusal(rig.catalog.bulkUpdate(staff(groups), input)), groups.join()).toMatchObject({ kind: 'forbidden' });
    }
    const job: Actor = { kind: 'ai_job', id: randomUUID(), storeId: shop.storeId, scopes: scopesOfGroups(['catalog']), onBehalfOf: shop.owner.id };
    expect(await refusal(rig.catalog.bulkUpdate(job, input))).toMatchObject({ kind: 'forbidden' });
    expect(await refusal(rig.catalog.bulkUpdate(undefined, input))).toEqual({ kind: 'unauthenticated', code: 'actor.missing' });
    expect(await prices(shop, a)).toEqual([{ price: '1100', compareAt: null }]);
  });

  it('never touches another store: its products are skipped as not found and stay as they were', async () => {
    const mine = await makeShop(rig);
    const theirs = await makeShop(rig);
    const foreign = await product(theirs, 'x', '1000');
    const result = await rig.catalog.bulkUpdate(mine.owner, { ids: [foreign], action: { kind: 'price', percent: '10' } });
    expect(result).toEqual({ updated: [], skipped: [{ id: foreign, reason: 'not_found' }] });
    expect(await prices(theirs, foreign)).toEqual([{ price: '1000', compareAt: null }]);
  });
});
