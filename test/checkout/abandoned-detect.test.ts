// ABN-2: the marking of abandoned carts is done in batches, one store after another in turn, and it leaves alone a
// cart that became an order, one with no contact, one with no lines and one touched lately.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { composeBackground, DEFAULT_INTERVALS, type Background } from '../../src/compose/background.ts';
import { loadConfig } from '../../src/config.ts';
import { testProviders } from '../support/provider-calls.ts';
import { CHECKOUT_HOST, formFor, keyOf, startPages, sessionHash, type Pages, type Shop } from '../checkout-pages/kit.ts';

let kit: Pages;
let background: Background | undefined;
const HOUR = 3_600_000;
beforeAll(async () => {
  kit = await startPages();
});
afterAll(async () => {
  await background?.halt();
  await kit.close();
});

const admin = () => kit.rig.catalog.stores.td.admin;
async function leave(shop: Shop, contact: Record<string, string> = { phone: '0555123456' }): Promise<string> {
  const cart = await kit.cart(shop);
  if (Object.keys(contact).length > 0) await kit.post(shop.host, '/cart/contact', contact, { headers: { cookie: `__Host-cart=${cart}` } });
  return cart;
}
const stateOf = async (cart: string): Promise<{ abandoned: boolean; token: string | null }> => {
  const r = await admin().query<{ abandoned_at: Date | null; recovery_token: string | null }>('SELECT abandoned_at, recovery_token FROM carts WHERE token_hash = $1', [sessionHash(cart)]);
  return { abandoned: r.rows[0]?.abandoned_at !== null && r.rows[0]?.abandoned_at !== undefined, token: r.rows[0]?.recovery_token ?? null };
};

describe('ABN-2: detection', () => {
  it('marks a cart with a contact after the hour, gives it a token, and leaves it marked on the next run', async () => {
    const shop = await kit.shop();
    const cart = await leave(shop);
    expect((await kit.rig.service.detectAbandonedCarts()).carts).toBe(0);
    kit.rig.clock.advance(HOUR + 1000);
    const ran = await kit.rig.service.detectAbandonedCarts();
    expect(ran.carts).toBeGreaterThanOrEqual(1);
    const state = await stateOf(cart);
    expect(state.abandoned).toBe(true);
    expect(state.token).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    const again = await kit.rig.service.detectAbandonedCarts();
    expect(again.carts).toBe(0);
    expect((await stateOf(cart)).token).toBe(state.token);
  });

  it('leaves alone a cart with no contact, one touched lately, and one with no lines', async () => {
    const shop = await kit.shop();
    const noContact = await leave(shop, {});
    const lately = await leave(shop);
    const empty = await leave(shop);
    kit.rig.clock.advance(HOUR + 1000);
    // The shopper of `lately` came back and changed the cart after the hour.
    await kit.rig.service.readCart({ subdomain: shop.subdomain, token: lately });
    await kit.rig.service.changeCart({ subdomain: shop.subdomain, token: empty, variantId: shop.variant.variantId, quantity: 0 });
    await kit.rig.service.detectAbandonedCarts();
    for (const cart of [noContact, lately, empty]) expect((await stateOf(cart)).abandoned, cart).toBe(false);
  });

  it('does not list a cart that became an order', async () => {
    const shop = await kit.shop();
    const cart = await leave(shop);
    const path = await kit.checkout(shop, cart);
    const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
    expect((await kit.post(CHECKOUT_HOST, path, formFor(shop, key))).statusCode).toBe(303);
    kit.rig.clock.advance(HOUR + 1000);
    await kit.rig.service.detectAbandonedCarts();
    expect((await stateOf(cart)).abandoned).toBe(false);
  });

  it('works in batches, one store after another: a store with many carts does not make a small one wait', async () => {
    const big = await kit.shop();
    const small = await kit.shop();
    const bigCarts: string[] = [];
    for (let i = 0; i < 7; i += 1) bigCarts.push(await leave(big));
    const smallCart = await leave(small);
    kit.rig.clock.advance(HOUR + 1000);
    // A budget that allows one round only: each store gets one batch of three, and the small store is done in it.
    const run = await kit.rig.service.detectAbandonedCarts({ batch: 3, budgetMs: 0 });
    expect(run.partial).toBe(true);
    expect((await stateOf(smallCart)).abandoned).toBe(true);
    const marked = (await Promise.all(bigCarts.map(stateOf))).filter((s) => s.abandoned).length;
    expect(marked).toBe(3);
    // The next run goes on where this one stopped, and every cart ends up marked.
    const rest = await kit.rig.service.detectAbandonedCarts({ batch: 3 });
    expect(rest.partial).toBe(false);
    expect((await Promise.all(bigCarts.map(stateOf))).every((s) => s.abandoned)).toBe(true);
  });

  it('a second run at the same moment skips carts the first holds instead of waiting for them', async () => {
    const shop = await kit.shop();
    for (let i = 0; i < 4; i += 1) await leave(shop);
    kit.rig.clock.advance(HOUR + 1000);
    const [a, b] = await Promise.all([kit.rig.service.detectAbandonedCarts({ batch: 2 }), kit.rig.service.detectAbandonedCarts({ batch: 2 })]);
    expect(a.carts + b.carts).toBeGreaterThanOrEqual(4);
    const left = await admin().query<{ n: number }>('SELECT count(*)::int AS n FROM carts WHERE store_id = $1 AND has_contact AND abandoned_at IS NULL', [shop.storeId]);
    expect(left.rows[0]?.n).toBe(0);
  });

  it('the platform role reads no phone or e-mail of a cart', async () => {
    const r = await admin().query<{ has: boolean }>("SELECT has_column_privilege('arabfy_platform', 'carts', 'phone', 'SELECT') AS has");
    expect(r.rows[0]?.has).toBe(false);
    const ok = await admin().query<{ has: boolean }>("SELECT has_column_privilege('arabfy_platform', 'carts', 'has_contact', 'SELECT') AS has");
    expect(ok.rows[0]?.has).toBe(true);
  });
});

describe('ABN-2: the job', () => {
  it('runs by itself on its own interval, under the job lease, and marks what is due', async () => {
    expect(DEFAULT_INTERVALS.abandonedMs).toBe(5 * 60 * 1000);
    const shop = await kit.shop();
    const cart = await leave(shop);
    kit.rig.clock.advance(HOUR + 1000);
    const lease = vi.fn();
    background = composeBackground({
      config: loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0' }),
      db: kit.rig.catalog.stores.td.db,
      clock: kit.rig.clock,
      stores: { deleteClosedStores: () => Promise.resolve([]) },
      orders: { expireDue: () => kit.orders.expireDue() },
      checkout: { sweepIdleCarts: () => Promise.resolve({ stores: 0, carts: 0 }), detectAbandonedCarts: (options) => kit.rig.service.detectAbandonedCarts(options) },
      live: { sweep: () => Promise.resolve(0) },
      providers: testProviders(),
      jobRun: (job, result) => lease(job, result),
      intervals: { abandonedMs: 30, dispatchMs: HOUR, workerMs: HOUR, expireMs: HOUR, buildSuccessMs: HOUR, liveSweepMs: HOUR, retentionMs: HOUR, retentionFirstMs: HOUR },
    });
    background.begin();
    await vi.waitFor(async () => expect((await stateOf(cart)).abandoned).toBe(true), { timeout: 5000, interval: 20 });
    await vi.waitFor(() => expect(lease).toHaveBeenCalledWith('abandoned_carts', 'ok'), { timeout: 5000, interval: 20 });
  }, 30_000);
});
