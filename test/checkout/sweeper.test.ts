// Carts expire after 30 days without activity (spec 10.1). The sweeper is a use
// case with no schedule yet: the worker lists the stores that have idle carts with
// the platform role (so it must SEE them: spec 7.1) and deletes inside each store.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresCheckout } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createHttpKit, type HttpKit, type Merchant } from './http-kit.ts';

let kit: HttpKit;

beforeAll(async () => {
  kit = await createHttpKit();
});

afterAll(async () => {
  await kit.close();
});

const DAY = 24 * 60 * 60 * 1000;

async function cartIn(shop: Merchant): Promise<string> {
  const v = await kit.variant(shop, { priceMinor: 100n });
  const made = await kit.checkout.addToCart({ subdomain: shop.subdomain, token: undefined, variantId: v.variantId, quantity: 1 });
  if (made.token === undefined) throw new Error('no cart');
  return made.token;
}

async function carts(shop: Merchant): Promise<number> {
  const r = await kit.h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM carts WHERE store_id = $1', [shop.storeId]);
  return Number(r.rows[0]?.n);
}

describe('sweeping idle carts', () => {
  it('deletes a cart idle for more than 30 days with its lines, and keeps one that is not', async () => {
    const shop = await kit.newMerchant();
    const idle = await cartIn(shop);
    const edge = await cartIn(shop);
    const fresh = await cartIn(shop);
    const now = kit.h.clock.now();
    const age = async (token: string, ms: number): Promise<void> => {
      const hash = createHash('sha256').update(token).digest('hex');
      await kit.h.td.admin.query('UPDATE carts SET updated_at = $2 WHERE token_hash = $1', [hash, new Date(now.getTime() - ms)]);
    };
    await age(idle, 30 * DAY + 1000);
    await age(edge, 30 * DAY);
    await age(fresh, 29 * DAY);
    const swept = await kit.checkout.sweepIdleCarts();
    expect(swept.carts).toBeGreaterThanOrEqual(1);
    expect(await carts(shop)).toBe(2);
    expect((await kit.checkout.readCart({ subdomain: shop.subdomain, token: idle })).token).toBeUndefined();
    expect((await kit.checkout.readCart({ subdomain: shop.subdomain, token: edge })).cart.lines).toHaveLength(1);
    const lines = await kit.h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM cart_lines WHERE store_id = $1', [shop.storeId]);
    expect(Number(lines.rows[0]?.n)).toBe(2);
  });

  it('counts a shopper\'s visit as activity', async () => {
    const shop = await kit.newMerchant();
    const token = await cartIn(shop);
    kit.h.clock.advance(20 * DAY);
    await kit.checkout.readCart({ subdomain: shop.subdomain, token });
    kit.h.clock.advance(20 * DAY);
    await kit.checkout.sweepIdleCarts();
    expect(await carts(shop)).toBe(1);
    kit.h.clock.advance(31 * DAY);
    await kit.checkout.sweepIdleCarts();
    expect(await carts(shop)).toBe(0);
  });

  it('sweeps every store that has idle carts, and touches no other', async () => {
    const a = await kit.newMerchant();
    const b = await kit.newMerchant();
    const c = await kit.newMerchant();
    for (const shop of [a, b, c]) await cartIn(shop);
    await kit.h.td.admin.query('UPDATE carts SET updated_at = $2 WHERE store_id = ANY($1::uuid[])', [[a.storeId, b.storeId], new Date(kit.h.clock.now().getTime() - 31 * DAY)]);
    const swept = await kit.checkout.sweepIdleCarts();
    expect(swept).toEqual({ stores: 2, carts: 2 });
    expect([await carts(a), await carts(b), await carts(c)]).toEqual([0, 0, 1]);
  });

  it('is seen by the platform role: the worker lists what it will sweep (spec 7.1)', async () => {
    const shop = await kit.newMerchant();
    await cartIn(shop);
    await kit.h.td.admin.query('UPDATE carts SET updated_at = $2 WHERE store_id = $1', [shop.storeId, new Date(kit.h.clock.now().getTime() - 40 * DAY)]);
    const repository = createPostgresCheckout(kit.h.td.db);
    expect(await repository.storesWithIdleCarts(new Date(kit.h.clock.now().getTime() - 30 * DAY))).toContain(shop.storeId);
    expect(await repository.storesWithIdleCarts(new Date(kit.h.clock.now().getTime() - 60 * DAY))).not.toContain(shop.storeId);
  });

  it('has nothing to do when nothing is idle', async () => {
    await kit.checkout.sweepIdleCarts();
    expect(await kit.checkout.sweepIdleCarts()).toEqual({ stores: 0, carts: 0 });
  });
});
