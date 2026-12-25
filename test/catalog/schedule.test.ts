// CAT-19: a product on a schedule (spec 18.5): from `publish_at` (inclusive) until `unpublish_at` (exclusive), read from the
// clock of the database on every read, so no job runs at the boundary minute, and the page cache moves with it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createCatalogRig, makeShop, viewRows, type CatalogRig, type Shop } from './kit.ts';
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

const visible = async (variantId: string): Promise<boolean> => (await viewRows(rig, shop.storeId, 'SELECT id FROM pub_catalog_variants WHERE id = $1', [variantId])).length === 1;
const revision = async (): Promise<bigint> => BigInt((await rig.stores.td.admin.query<{ r: string }>('SELECT store_revision_now($1) AS r', [shop.storeId])).rows[0]?.r ?? '0');
const inSeconds = (s: number): string => new Date(Date.now() + s * 1000).toISOString();
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('CAT-19: schedule', () => {
  it('starts at the minute: inclusive at the start, exclusive at the end, judged by the database clock', async () => {
    const r = await rig.stores.td.admin.query<{ start: boolean; end: boolean; before: boolean; after: boolean }>(
      `SELECT catalog_live(now(), NULL) AS start, catalog_live(NULL, now()) AS end,
              catalog_live(now() + interval '1 second', NULL) AS before, catalog_live(NULL, now() + interval '1 second') AS after`,
    );
    expect(r.rows[0]).toEqual({ start: true, end: false, before: false, after: true });
  });

  it('hides a product until its start, shows it from then, and hides it again at its end', async () => {
    const made = await item(rig, shop, 1000n);
    expect(await visible(made.variantId)).toBe(true);
    await rig.catalog.updateProduct(shop.owner, made.productId, { publishAt: inSeconds(2) });
    expect(await visible(made.variantId)).toBe(false);
    await wait(2300);
    expect(await visible(made.variantId)).toBe(true);
    await rig.catalog.updateProduct(shop.owner, made.productId, { unpublishAt: inSeconds(2), publishAt: null });
    expect(await visible(made.variantId)).toBe(true);
    await wait(2300);
    expect(await visible(made.variantId)).toBe(false);
  });

  it('moves the revision the page cache is keyed by when a boundary passes, with no row changing', async () => {
    const made = await item(rig, shop, 1000n);
    await rig.catalog.updateProduct(shop.owner, made.productId, { publishAt: inSeconds(2) });
    const before = await revision();
    await wait(2300);
    const after = await revision();
    expect(after).toBeGreaterThan(before);
    expect(await revision()).toBe(after);
  });

  it('keeps the schedule out of a product that is a draft or archived: it is not shown whatever the dates say', async () => {
    const made = await item(rig, shop, 1000n);
    await rig.catalog.updateProduct(shop.owner, made.productId, { publishAt: inSeconds(-60), unpublishAt: inSeconds(3600) });
    expect(await visible(made.variantId)).toBe(true);
    await rig.catalog.archiveProduct(shop.owner, made.productId);
    expect(await visible(made.variantId)).toBe(false);
  });

  it('refuses an end that is not after the start, a time with no offset, and clears with null', async () => {
    const made = await item(rig, shop, 1000n);
    const refusal = async (input: Parameters<typeof rig.catalog.updateProduct>[2]): Promise<AppError> => {
      const error = await rig.catalog.updateProduct(shop.owner, made.productId, input).then(() => undefined, (e: unknown) => e);
      if (!(error instanceof AppError)) throw new Error('expected a refusal');
      return error;
    };
    expect(await refusal({ publishAt: '2027-01-01T10:00:00Z', unpublishAt: '2027-01-01T10:00:00Z' })).toMatchObject({ code: 'catalog.schedule_order' });
    expect(await refusal({ publishAt: '2027-01-01T10:00:00' })).toMatchObject({ code: 'catalog.schedule_invalid' });
    const set = await rig.catalog.updateProduct(shop.owner, made.productId, { publishAt: '2027-01-01T10:00:00+03:00' });
    expect(set.publishAt?.toISOString()).toBe('2027-01-01T07:00:00.000Z');
    expect((await rig.catalog.updateProduct(shop.owner, made.productId, { publishAt: null })).publishAt).toBeNull();
  });
});
