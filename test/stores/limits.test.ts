// PLN-1: going over the plan's limit on products, stores per account or staff is refused with a clear
// message in Arabic and English, and nothing is deleted. The numbers of the plans are the owner's
// decision (spec decision 3): the test lowers the first plan's limits itself and asks the rule, not the number.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { PLANS_MESSAGES } from '../../src/modules/plans/http/messages.ts';
import { createCatalogRig, makeShop, type CatalogRig } from '../catalog/kit.ts';
import { account, confirmEmail, makeStore, ownerActor } from './kit.ts';

let rig: CatalogRig;

beforeAll(async () => {
  rig = await createCatalogRig();
  await rig.stores.td.admin.query('UPDATE plans SET max_products = 2, max_stores = 2, max_staff = 1 WHERE code = $1', ['starter']);
});
afterAll(async () => {
  await rig.stores.td.drop();
});

async function refusal(run: Promise<unknown>): Promise<{ kind: string; code: string; details: unknown }> {
  try {
    await run;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { kind: error.kind, code: error.code, details: error.details };
  }
  throw new Error('expected a refusal');
}

async function count(sqlText: string, params: readonly unknown[]): Promise<number> {
  const r = await rig.stores.td.admin.query<{ n: string }>(sqlText, [...params]);
  return Number(r.rows[0]?.n ?? 0);
}

describe('products', () => {
  it('refuses the product over the limit with a plan refusal, and deletes nothing', async () => {
    const shop = await makeShop(rig);
    await rig.catalog.createProduct(shop.owner, { titleEn: 'One', handle: 'one' });
    await rig.catalog.createProduct(shop.owner, { titleEn: 'Two', handle: 'two' });

    const refused = await refusal(rig.catalog.createProduct(shop.owner, { titleEn: 'Three', handle: 'three' }));
    expect(refused).toEqual({ kind: 'limit', code: 'plan.products_limit', details: { limit: 2 } });

    const titles = await rig.stores.td.admin.query<{ title_en: string }>('SELECT title_en FROM catalog_products WHERE store_id = $1 ORDER BY title_en', [shop.storeId]);
    expect(titles.rows.map((r) => r.title_en)).toEqual(['One', 'Two']);
  });

  it('counts per store: another store of the same plan is not affected', async () => {
    const full = await makeShop(rig);
    const other = await makeShop(rig);
    await rig.catalog.createProduct(full.owner, { titleEn: 'A', handle: 'a' });
    await rig.catalog.createProduct(full.owner, { titleEn: 'B', handle: 'b' });
    await rig.catalog.createProduct(other.owner, { titleEn: 'C', handle: 'c' });
    expect((await rig.catalog.createProduct(other.owner, { titleEn: 'D', handle: 'd' })).handle).toBe('d');
  });

  it('lets exactly the limit through when products arrive together', async () => {
    const shop = await makeShop(rig);
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => rig.catalog.createProduct(shop.owner, { titleEn: `Race ${String(i)}`, handle: `race-${String(i)}` })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(await count('SELECT count(*) AS n FROM catalog_products WHERE store_id = $1', [shop.storeId])).toBe(2);
    for (const r of results) if (r.status === 'rejected') expect(isAppError(r.reason) && r.reason.code).toBe('plan.products_limit');
  });

  it('never deletes when the limit is lowered under what a store already has', async () => {
    const shop = await makeShop(rig);
    await rig.catalog.createProduct(shop.owner, { titleEn: 'Keep 1', handle: 'keep-1' });
    await rig.catalog.createProduct(shop.owner, { titleEn: 'Keep 2', handle: 'keep-2' });
    await rig.stores.td.admin.query('UPDATE plans SET max_products = 1 WHERE code = $1', ['starter']);
    try {
      expect((await refusal(rig.catalog.createProduct(shop.owner, { titleEn: 'Keep 3', handle: 'keep-3' }))).code).toBe('plan.products_limit');
      expect(await count('SELECT count(*) AS n FROM catalog_products WHERE store_id = $1', [shop.storeId])).toBe(2);
    } finally {
      await rig.stores.td.admin.query('UPDATE plans SET max_products = 2 WHERE code = $1', ['starter']);
    }
  });
});

describe('stores per account', () => {
  it('refuses the store over the limit, and the stores it already has stay', async () => {
    const owner = account();
    await confirmEmail(rig.stores, owner);
    const first = await makeStore(rig.stores, owner);
    const second = await makeStore(rig.stores, owner);

    const refused = await refusal(makeStore(rig.stores, owner));
    expect(refused).toEqual({ kind: 'limit', code: 'plan.stores_limit', details: { limit: 2 } });

    const stores = await rig.stores.service.listMyStores(owner);
    expect(stores.map((s) => s.id).toSorted()).toEqual([first.store.id, second.store.id].toSorted());
    expect(await count('SELECT count(*) AS n FROM stores WHERE owner_account_id = $1', [owner.id])).toBe(2);
  });

  it('counts a store the owner closed (it can be reopened) and not the account next door', async () => {
    const owner = account();
    await confirmEmail(rig.stores, owner);
    const first = await makeStore(rig.stores, owner);
    await makeStore(rig.stores, owner);
    await rig.stores.service.approveStore({ kind: 'platform_admin', id: randomUUID(), storeId: first.store.id, scopes: new Set() });
    await rig.stores.service.closeStore(ownerActor(owner, first.store.id));
    expect((await refusal(makeStore(rig.stores, owner))).code).toBe('plan.stores_limit');

    const neighbour = await makeStore(rig.stores);
    expect(neighbour.store.id).toBeTruthy();
  });
});

describe('staff', () => {
  it('refuses the staff member over the limit, and the team stays as it was', async () => {
    const { owner, store } = await makeStore(rig.stores);
    const actor = ownerActor(owner, store.id);
    const first = randomUUID();
    const second = randomUUID();
    await rig.stores.service.inviteStaff(actor, { accountId: first, groups: ['orders'] });

    const refused = await refusal(rig.stores.service.inviteStaff(actor, { accountId: second, groups: ['orders'] }));
    expect(refused).toEqual({ kind: 'limit', code: 'plan.staff_limit', details: { limit: 1 } });

    const members = await rig.stores.service.listMembers(actor);
    expect(members.map((m) => m.accountId).toSorted()).toEqual([owner.id, first].toSorted());
  });

  it('does not count the owner, and frees a seat when a member is removed', async () => {
    const { owner, store } = await makeStore(rig.stores);
    const actor = ownerActor(owner, store.id);
    const first = randomUUID();
    await rig.stores.service.inviteStaff(actor, { accountId: first, groups: ['orders'] });
    await rig.stores.service.removeMember(actor, { accountId: first });
    const second = randomUUID();
    expect((await rig.stores.service.inviteStaff(actor, { accountId: second, groups: ['orders'] })).accountId).toBe(second);
  });
});

describe('the words', () => {
  it.each(['plan.products_limit', 'plan.stores_limit', 'plan.staff_limit'])('%s has a sentence in Arabic and one in English', (code) => {
    expect(PLANS_MESSAGES.ar[code]).toMatch(/[؀-ۿ]/u);
    expect(PLANS_MESSAGES.en[code]).toMatch(/^[\x20-\x7E’]+$/u);
  });
});
