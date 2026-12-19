// Paged lists of the Postgres storefront (spec 11.3): a list is read as a page
// of ids with the size of the whole list in the same row, then the rows by id.
// What that must not change: order (ties in a collection go to the newest), the
// true total on a page past the end, and what is left out (drafts, other stores).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import type { OpenedStorefront } from '../../src/modules/themes/infra/data/opened.ts';
import { closeKeptRenderConnection } from '../../src/modules/themes/infra/data/render-session.ts';
import { seedCollection, seedProduct, seedStore, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let shop: SeededStore;
let other: SeededStore;
const opened: OpenedStorefront[] = [];
const day = (n: number): string => `2026-01-${String(n).padStart(2, '0')}T00:00:00Z`;

async function open(store: SeededStore): Promise<OpenedStorefront> {
  const o = await openPostgresStorefrontWith({ database: td.name }, store.id, 'en', { persistent: true });
  opened.push(o);
  return o;
}

beforeAll(async () => {
  td = await createTestDatabase();
  shop = await seedStore(td, 'pages-shop');
  other = await seedStore(td, 'pages-other');
  const ids: Record<string, string> = {};
  for (const [handle, createdAt] of [['oldest', day(1)], ['middle', day(2)], ['newest', day(3)]] as const) {
    ids[handle] = (await seedProduct(td, shop.id, { handle, createdAt, titleEn: `Item ${handle}`, variants: [{ price: 100 }] })).id;
  }
  const draft = await seedProduct(td, shop.id, { handle: 'draft-one', status: 'draft', createdAt: day(4) });
  const bare = await seedProduct(td, shop.id, { handle: 'bare', variants: [], createdAt: day(5) });
  const foreign = await seedProduct(td, other.id, { handle: 'foreign', createdAt: day(6) });

  // One collection where every link has the same position (the newest must lead), one in the merchant's order.
  const ties = await seedCollection(td, shop.id, { handle: 'ties' });
  const ordered = await seedCollection(td, shop.id, { handle: 'ordered' });
  await seedCollection(td, shop.id, { handle: 'second', position: 1 });
  await seedCollection(td, shop.id, { handle: 'hidden', status: 'draft' });
  for (const id of [ids['oldest'], ids['newest'], ids['middle'], draft.id, bare.id]) {
    await td.admin.query('INSERT INTO catalog_collection_products (store_id, collection_id, product_id, position) VALUES ($1, $2, $3, 0)', [shop.id, ties, id]);
  }
  for (const [position, handle] of [[2, 'newest'], [0, 'middle'], [1, 'oldest']] as const) {
    await td.admin.query('INSERT INTO catalog_collection_products (store_id, collection_id, product_id, position) VALUES ($1, $2, $3, $4)', [shop.id, ordered, ids[handle], position]);
  }
  await td.admin.query('INSERT INTO catalog_collection_products (store_id, collection_id, product_id, position) VALUES ($1, $2, $3, 0)', [other.id, (await seedCollection(td, other.id, { handle: 'ties' })), foreign.id]);
});

afterAll(async () => {
  await Promise.all(opened.map((o) => o.close()));
  await closeKeptRenderConnection();
  await td.drop();
});

const handles = (page: { items: readonly { handle: string }[] }): string[] => page.items.map((p) => p.handle);

describe('collection products', () => {
  it('ties on position go to the newest product, and drafts, variant-less products and other stores are not in it', async () => {
    const o = await open(shop);
    const page = await o.data.collectionProducts('ties', { page: 1, pageSize: 10 });
    expect(handles(page)).toEqual(['newest', 'middle', 'oldest']);
    expect(page.total).toBe(3);
    await o.close();
  });

  it("a position before age: the merchant's order wins", async () => {
    const o = await open(shop);
    const page = await o.data.collectionProducts('ordered', { page: 1, pageSize: 10 });
    expect(handles(page)).toEqual(['middle', 'oldest', 'newest']);
    await o.close();
  });

  it('pages cover the list once, and a page past the end is empty with the true total', async () => {
    const o = await open(shop);
    const first = await o.data.collectionProducts('ties', { page: 1, pageSize: 2 });
    const second = await o.data.collectionProducts('ties', { page: 2, pageSize: 2 });
    const past = await o.data.collectionProducts('ties', { page: 9, pageSize: 2 });
    expect([...handles(first), ...handles(second)]).toEqual(['newest', 'middle', 'oldest']);
    expect([first.total, second.total, past.total]).toEqual([3, 3, 3]);
    expect(past.items).toEqual([]);
    await o.close();
  });

  it('an unknown, draft or foreign collection is empty with a total of zero', async () => {
    const o = await open(shop);
    for (const handle of ['nope', 'hidden']) {
      expect(await o.data.collectionProducts(handle, { page: 1, pageSize: 10 })).toMatchObject({ items: [], total: 0 });
    }
    await o.close();
    const theirs = await open(other);
    expect(handles(await theirs.data.collectionProducts('ties', { page: 1, pageSize: 10 }))).toEqual(['foreign']);
    await theirs.close();
  });

  it('the collection and the page of its products agree on the count', async () => {
    const o = await open(shop);
    const collection = await o.data.collection('ties');
    const page = await o.data.collectionProducts('ties', { page: 1, pageSize: 1 });
    expect(collection?.productCount).toBe(3);
    expect(page.total).toBe(collection?.productCount);
    await o.close();
  });
});

describe('collections and products lists', () => {
  it('collections come in the merchant order with the published count, drafts left out; past the end the total stays', async () => {
    const o = await open(shop);
    const page = await o.data.collections({ page: 1, pageSize: 10 });
    expect(handles(page)).toEqual(['ties', 'ordered', 'second']);
    expect(page.items.map((c) => c.productCount)).toEqual([3, 3, 0]);
    expect(page.total).toBe(3);
    const past = await o.data.collections({ page: 4, pageSize: 1 });
    expect(past).toMatchObject({ items: [], total: 3 });
    await o.close();
  });

  it('all products: newest first, with the published total, and the same on a page past the end', async () => {
    const o = await open(shop);
    const page = await o.data.allProducts({ page: 1, pageSize: 2 });
    expect(handles(page)).toEqual(['newest', 'middle']);
    expect(page.total).toBe(3);
    expect(await o.data.allProducts({ page: 5, pageSize: 2 })).toMatchObject({ items: [], total: 3 });
    await o.close();
  });

  it('search total counts every match, not just the page', async () => {
    const o = await open(shop);
    const page = await o.data.search('item', { page: 1, pageSize: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.total).toBe(3);
    expect(await o.data.search('item', { page: 3, pageSize: 2 })).toMatchObject({ items: [], total: 3 });
    expect(await o.data.search('', { page: 1, pageSize: 2 })).toMatchObject({ items: [], total: 0 });
    await o.close();
  });
});
