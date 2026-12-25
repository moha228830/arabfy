// CAT-22: collections nest (spec 18.5): a collection is never its own ancestor, the tree is at most three levels deep,
// and the database holds the same line for a writer that skips the use case.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createCatalogRig, makeShop, viewRows, type CatalogRig, type Shop } from './kit.ts';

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

const make = (name: string, parentId?: string | null) => rig.catalog.createCollection(shop.owner, { titleEn: name, ...(parentId === undefined ? {} : { parentId }) });

describe('CAT-22: nested collections', () => {
  it('keeps a parent, lists it, and moves a collection back to the top with null', async () => {
    const top = await make('Clothes');
    const child = await make('Shirts', top.id);
    expect(child.parentId).toBe(top.id);
    expect((await rig.catalog.listCollections(shop.owner)).find((c) => c.id === child.id)?.parentId).toBe(top.id);
    expect((await rig.catalog.updateCollection(shop.owner, child.id, { parentId: null })).parentId).toBeNull();
  });

  it('refuses a collection under itself, under its child, and under its grandchild', async () => {
    const a = await make('A');
    const b = await make('B', a.id);
    const c = await make('C', b.id);
    expect(await refusal(rig.catalog.updateCollection(shop.owner, a.id, { parentId: a.id }))).toMatchObject({ code: 'catalog.collection_cycle' });
    expect(await refusal(rig.catalog.updateCollection(shop.owner, a.id, { parentId: b.id }))).toMatchObject({ code: 'catalog.collection_cycle' });
    expect(await refusal(rig.catalog.updateCollection(shop.owner, a.id, { parentId: c.id }))).toMatchObject({ code: 'catalog.collection_cycle' });
    expect((await rig.catalog.listCollections(shop.owner)).find((x) => x.id === a.id)?.parentId).toBeNull();
  });

  it('allows three levels and refuses a fourth, whether it is made there or moved there', async () => {
    const l1 = await make('L1');
    const l2 = await make('L2', l1.id);
    const l3 = await make('L3', l2.id);
    expect(await refusal(make('L4', l3.id))).toMatchObject({ code: 'catalog.collection_too_deep' });
    const loose = await make('Loose');
    expect(await refusal(rig.catalog.updateCollection(shop.owner, loose.id, { parentId: l3.id }))).toMatchObject({ code: 'catalog.collection_too_deep' });
    // Moving a branch under another that would make its leaves too deep is refused too.
    const branch = await make('Branch');
    await make('Twig', branch.id);
    expect(await refusal(rig.catalog.updateCollection(shop.owner, branch.id, { parentId: l2.id }))).toMatchObject({ code: 'catalog.collection_too_deep' });
  });

  it('refuses a parent that is not the store\'s', async () => {
    const other = await makeShop(rig);
    const foreign = await rig.catalog.createCollection(other.owner, { titleEn: 'Theirs' });
    expect(await refusal(make('Mine', foreign.id))).toMatchObject({ code: 'catalog.collection_parent_unknown' });
  });

  it('holds the line in the database for a writer that skips the use case', async () => {
    const a = await make('DbA');
    const b = await make('DbB', a.id);
    const error = await rig.stores.td.admin.query('UPDATE catalog_collections SET parent_id = $1 WHERE id = $2', [b.id, a.id]).then(() => undefined, (e: unknown) => e);
    expect(String(error)).toContain('catalog.collection_cycle');
  });

  it('shows a storefront the parent of a collection, only when the parent is on sale', async () => {
    const top = await make('Visible top');
    const kid = await make('Visible kid', top.id);
    const rows = await viewRows<{ parent_id: string | null }>(rig, shop.storeId, 'SELECT parent_id FROM pub_catalog_collections WHERE id = $1', [kid.id]);
    expect(rows).toEqual([]);
    await rig.catalog.updateCollection(shop.owner, kid.id, { status: 'active' });
    const after = await viewRows<{ parent_id: string | null }>(rig, shop.storeId, 'SELECT parent_id FROM pub_catalog_collections WHERE id = $1', [kid.id]);
    expect(after).toEqual([{ parent_id: top.id }]);
  });
});
