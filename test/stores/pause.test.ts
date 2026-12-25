// UI-16: pausing a store for a while. Visitors read «closed for now» in the store's own name and language, checkout and
// the order are refused, resuming brings the store back as it was, and none of it starts the 30 days that end in deletion.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { createStoresService, type StoresService } from '../../src/modules/stores/index.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import { CHECKOUT_HOST, formFor, keyOf, startPages, type Pages, type Shop } from '../checkout-pages/kit.ts';
import { freshIp } from '../orders/kit.ts';
import { startHarness, storeHost, type Harness } from '../themes/storefront-kit.ts';
import { adminActor, admin, createRig, DAY, makeActiveStore, ownerActor, START, type Rig } from './kit.ts';

describe('the owner pauses and resumes', () => {
  let rig: Rig;
  beforeAll(async () => {
    rig = await createRig();
  });
  afterAll(async () => {
    await rig.td.drop();
  });

  async function activeStore() {
    rig.clock.set(START);
    const { owner, store } = await makeActiveStore(rig);
    return { id: store.id, owner: ownerActor(owner, store.id), admin: adminActor(admin(), store.id) };
  }

  it('shows in the summary, leaves the status active, and starts no deletion', async () => {
    const s = await activeStore();
    expect((await rig.service.pauseStore(s.owner)).paused).toBe(true);
    const row = await rig.td.admin.query<{ status: string; closed_at: Date | null; paused_at: Date | null }>('SELECT status, closed_at, paused_at FROM stores WHERE id = $1', [s.id]);
    expect(row.rows[0]).toMatchObject({ status: 'active', closed_at: null });
    expect(row.rows[0]?.paused_at?.getTime()).toBe(START.getTime());
    rig.clock.set(new Date(START.getTime() + 45 * DAY));
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([]);
    expect((await rig.service.resumeStore(s.owner)).paused).toBe(false);
    const after = await rig.td.admin.query<{ paused_at: Date | null }>('SELECT paused_at FROM stores WHERE id = $1', [s.id]);
    expect(after.rows[0]?.paused_at).toBeNull();
  });

  it('is the owner\'s alone, writes its trace, and cannot be done twice', async () => {
    const s = await activeStore();
    await expect(rig.service.pauseStore(s.admin)).rejects.toMatchObject({ code: 'store.owner_only' });
    await expect(rig.service.resumeStore(s.owner)).rejects.toMatchObject({ code: 'store.not_paused' });
    await rig.service.pauseStore(s.owner);
    await expect(rig.service.pauseStore(s.owner)).rejects.toMatchObject({ code: 'store.already_paused' });
    await rig.service.resumeStore(s.owner);
    const trace = await rig.td.admin.query<{ action: string }>("SELECT action FROM audit_log WHERE store_id = $1 AND action IN ('store.paused', 'store.resumed') ORDER BY created_at, id", [s.id]);
    expect(trace.rows.map((r) => r.action)).toEqual(['store.paused', 'store.resumed']);
  });

  it('applies to a store that is shown to visitors only', async () => {
    rig.clock.set(START);
    const made = await rig.service.createStore({ kind: 'account', id: randomUUID() }, { name: 'Waiting', subdomain: `wait-${randomUUID().slice(0, 8)}`, currency: 'SAR' });
    const waiting: Actor = { kind: 'owner', id: randomUUID(), storeId: made.id, scopes: OWNER_SCOPES };
    await expect(rig.service.pauseStore(waiting)).rejects.toMatchObject({ code: 'store.transition_invalid' });
  });
});

describe('a visitor of a paused store', () => {
  let h: Harness;
  let stores: StoresService;
  let owner: Actor;

  beforeAll(async () => {
    h = await startHarness({ hotPath: true, pageCacheBytes: 2_000_000 });
    stores = createStoresService({ repository: createPostgresStores(h.td.db, h.clock), clock: h.clock, accountEmail: { emailConfirmed: () => Promise.resolve(true) } });
  }, 120_000);
  afterAll(async () => {
    await h.close();
  });

  async function liveShop(subdomain: string): Promise<string> {
    const shop = await h.seedLiveStore(subdomain, { nameAr: 'متجر الورد', nameEn: 'Rose Shop' });
    owner = { kind: 'owner', id: randomUUID(), storeId: shop.id, scopes: OWNER_SCOPES };
    return shop.id;
  }
  /** The memory of the hot path holds a revision for a few seconds. */
  const later = (): void => h.clock.advance(10_000);

  it('reads «closed for now» with the store\'s name in the language it asks, 503 with a wait, never kept', async () => {
    await liveShop('pause-a');
    const open = await h.get(storeHost('pause-a'), '/');
    expect(open.statusCode).toBe(200);
    await stores.pauseStore(owner);
    later();
    const paused = await h.get(storeHost('pause-a'), '/');
    expect(paused.statusCode).toBe(503);
    expect(Number(paused.headers['retry-after'])).toBeGreaterThan(0);
    expect(String(paused.headers['cache-control'])).toContain('no-store');
    expect(paused.body).toContain('مغلق مؤقتًا');
    expect(paused.body).toContain('متجر الورد');
    expect(paused.body).toContain('robots" content="noindex');
    expect(paused.body).not.toContain('<main id="main"');
    const english = await h.get(storeHost('pause-a'), '/?lang=en');
    expect(english.body).toContain('Temporarily closed');
    expect(english.body).toContain('Rose Shop');
    expect(english.body).toContain('lang="en"');
  });

  it('reaches every page of the store, not the front page alone', async () => {
    await liveShop('pause-b');
    await stores.pauseStore(owner);
    later();
    for (const path of ['/products/oud', '/collections/all', '/cart', '/policies/shipping']) {
      expect((await h.get(storeHost('pause-b'), path)).body).toContain('مغلق مؤقتًا');
    }
  });

  it('brings the page back as it was when the owner resumes', async () => {
    await liveShop('pause-c');
    const before = await h.get(storeHost('pause-c'), '/');
    await stores.pauseStore(owner);
    later();
    expect((await h.get(storeHost('pause-c'), '/')).statusCode).toBe(503);
    await stores.resumeStore(owner);
    later();
    const after = await h.get(storeHost('pause-c'), '/');
    expect(after.statusCode).toBe(200);
    expect(after.body).toBe(before.body);
  });
});

describe('the shopper of a paused store', () => {
  let kit: Pages;
  let shop: Shop;
  beforeAll(async () => {
    kit = await startPages();
    shop = await kit.shop();
    await kit.rig.catalog.stores.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [shop.storeId]);
  }, 120_000);
  afterAll(async () => {
    await kit.close();
  });
  const stores = (): StoresService => kit.rig.catalog.stores.service;

  it('cannot start a checkout, and a checkout started before the pause cannot place its order', async () => {
    const token = await kit.cart(shop);
    const path = await kit.checkout(shop, token);
    const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
    await stores().pauseStore(shop.owner);

    const refusedStart = await kit.post(shop.host, '/checkout', {}, { headers: { cookie: `__Host-cart=${token}` } });
    // Sent back to the cart page, which for a paused store says «closed for now».
    expect(refusedStart.statusCode).toBe(303);
    expect(refusedStart.headers['location']).toBe('/cart');

    const before = await kit.orderCount(shop);
    const refusedOrder = await kit.post(CHECKOUT_HOST, path, formFor(shop, key), { ip: freshIp() });
    expect(refusedOrder.statusCode).toBe(409);
    expect(refusedOrder.body).toContain('المتجر مغلق مؤقتًا');
    expect(await kit.orderCount(shop)).toBe(before);

    await stores().resumeStore(shop.owner);
    const placed = await kit.post(CHECKOUT_HOST, path, formFor(shop, key), { ip: freshIp() });
    expect(placed.statusCode).toBe(303);
    expect(await kit.orderCount(shop)).toBe(before + 1);
  });
});
