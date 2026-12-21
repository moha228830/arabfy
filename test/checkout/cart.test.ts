// The shopper's cart as use cases (spec 10.1): a server-side cart found by the
// hash of a random token, lines added, changed and removed, and lines that can no
// longer be bought removed on read with a message code. Prices come from the
// catalog now, never from the caller.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import type { CartRequest, CartResult } from '../../src/modules/checkout/index.ts';
import { createHttpKit, type HttpKit, type Merchant } from './http-kit.ts';

let kit: HttpKit;
let shop: Merchant;

beforeAll(async () => {
  kit = await createHttpKit();
  shop = await kit.newMerchant();
});

afterAll(async () => {
  await kit.close();
});

function asShopper(subdomain: string, token: string | undefined): CartRequest {
  return { subdomain, token };
}

async function refusedWith(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'accepted';
}

function tokenOf(result: CartResult): string {
  if (result.token === undefined) throw new Error('no cart token');
  return result.token;
}

describe('adding to the cart', () => {
  it('makes a cart with a 128-bit random token and keeps only its hash', async () => {
    const v = await kit.variant(shop, { priceMinor: 2500n });
    const added = await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: v.variantId, quantity: 2 });
    const token = tokenOf(added);
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(added.cart.lines).toHaveLength(1);
    expect(added.cart.lines[0]).toMatchObject({ variantId: v.variantId, quantity: 2, unitPriceMinor: '2500', lineTotalMinor: '5000' });
    expect(added.cart.subtotalMinor).toBe('5000');
    expect(added.cart.itemCount).toBe(2);
    expect(added.cart.currency).toBe('SAR');

    const rows = await kit.h.td.admin.query<{ token_hash: string }>('SELECT token_hash FROM carts WHERE store_id = $1', [shop.storeId]);
    const hashes = rows.rows.map((r) => r.token_hash);
    expect(hashes).toContain(createHash('sha256').update(token).digest('hex'));
    expect(hashes).not.toContain(token);
  });

  it('gives every new cart a different token', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    const tokens = new Set<string>();
    for (let n = 0; n < 20; n += 1) tokens.add(tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: v.variantId, quantity: 1 })));
    expect(tokens.size).toBe(20);
  });

  it('adds to the same line when the variant is added again, and keeps the order of lines', async () => {
    const a = await kit.variant(shop, { priceMinor: 100n });
    const b = await kit.variant(shop, { priceMinor: 200n });
    let result = await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: a.variantId, quantity: 1 });
    const token = tokenOf(result);
    result = await kit.checkout.addToCart({ ...asShopper(shop.subdomain, token), variantId: b.variantId, quantity: 1 });
    result = await kit.checkout.addToCart({ ...asShopper(shop.subdomain, token), variantId: a.variantId, quantity: 4 });
    expect(result.cart.lines.map((l) => [l.variantId, l.quantity])).toEqual([[a.variantId, 5], [b.variantId, 1]]);
    expect(result.token).toBe(token);
  });

  it('reads the price from the catalog at the moment of the read', async () => {
    const v = await kit.variant(shop, { priceMinor: 1000n });
    const token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: v.variantId, quantity: 3 }));
    await kit.catalog.updateVariant(shop.actor, v.productId, v.variantId, { priceMinor: '1250' });
    const read = await kit.checkout.readCart(asShopper(shop.subdomain, token));
    expect(read.cart.lines[0]?.unitPriceMinor).toBe('1250');
    expect(read.cart.subtotalMinor).toBe('3750');
  });

  it('refuses what cannot be bought, and what is not a quantity', async () => {
    const countCarts = async (): Promise<string | undefined> => (await kit.h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM carts')).rows[0]?.n;
    const before = await countCarts();
    const draft = await kit.variant(shop, { priceMinor: 100n, publish: false });
    const soldOut = await kit.variant(shop, { priceMinor: 100n, stock: 0 });
    const fine = await kit.variant(shop, { priceMinor: 100n });
    const add = (variantId: string, quantity: number): Promise<CartResult> => kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId, quantity });
    expect(await refusedWith(add(draft.variantId, 1))).toBe('checkout.product_unavailable');
    expect(await refusedWith(add(soldOut.variantId, 1))).toBe('checkout.sold_out');
    expect(await refusedWith(add('not-an-id', 1))).toBe('checkout.variant_unknown');
    expect(await refusedWith(add('99999999-9999-4999-8999-999999999999', 1))).toBe('checkout.variant_unknown');
    for (const quantity of [0, -2, 1.5, 1001, Number.NaN]) expect(await refusedWith(add(fine.variantId, quantity)), String(quantity)).toBe('checkout.quantity_invalid');
    // A refused first add leaves no empty cart behind.
    expect(await countCarts()).toBe(before);
  });

  it('refuses to grow a line past 1000, and the cart is left as it was', async () => {
    // The merchant lets a line hold up to 1000, so the limit under test is the cart's own.
    await kit.h.td.admin.query('INSERT INTO order_settings (store_id, line_quantity_cap) VALUES ($1, 1000) ON CONFLICT (store_id) DO UPDATE SET line_quantity_cap = 1000', [shop.storeId]);
    const v = await kit.variant(shop, { priceMinor: 100n });
    const token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: v.variantId, quantity: 600 }));
    expect(await refusedWith(kit.checkout.addToCart({ ...asShopper(shop.subdomain, token), variantId: v.variantId, quantity: 600 }))).toBe('checkout.quantity_invalid');
    expect((await kit.checkout.readCart(asShopper(shop.subdomain, token))).cart.lines[0]?.quantity).toBe(600);
  });

  it('holds 100 lines and refuses the 101st', async () => {
    const first = await kit.variant(shop, { priceMinor: 100n });
    const token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: first.variantId, quantity: 1 }));
    for (let n = 1; n < 100; n += 1) {
      const v = await kit.variant(shop, { priceMinor: 100n });
      await kit.checkout.addToCart({ ...asShopper(shop.subdomain, token), variantId: v.variantId, quantity: 1 });
    }
    const extra = await kit.variant(shop, { priceMinor: 100n });
    expect(await refusedWith(kit.checkout.addToCart({ ...asShopper(shop.subdomain, token), variantId: extra.variantId, quantity: 1 }))).toBe('checkout.too_many_lines');
    // More of a line already in the cart is not a new line.
    await kit.checkout.addToCart({ ...asShopper(shop.subdomain, token), variantId: first.variantId, quantity: 1 });
  }, 60_000);

  it('does not lose a quantity when two requests add to one cart at the same moment', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    const token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: v.variantId, quantity: 1 }));
    await Promise.all(Array.from({ length: 8 }, () => kit.checkout.addToCart({ ...asShopper(shop.subdomain, token), variantId: v.variantId, quantity: 1 })));
    expect((await kit.checkout.readCart(asShopper(shop.subdomain, token))).cart.lines[0]?.quantity).toBe(9);
  });
});

async function cartOfThree(): Promise<{ token: string; ids: string[] }> {
  const ids: string[] = [];
  let token: string | undefined;
  for (const price of [100n, 200n, 300n]) {
    const v = await kit.variant(shop, { priceMinor: price });
    ids.push(v.variantId);
    token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, token), variantId: v.variantId, quantity: 1 }));
  }
  return { token: token ?? '', ids };
}

describe('changing and removing lines', () => {
  it('sets a quantity by variant, by position, and removes with zero', async () => {
    const { token, ids } = await cartOfThree();
    let result = await kit.checkout.changeCart({ ...asShopper(shop.subdomain, token), variantId: ids[1], quantity: 7 });
    expect(result.cart.lines.map((l) => l.quantity)).toEqual([1, 7, 1]);
    result = await kit.checkout.changeCart({ ...asShopper(shop.subdomain, token), line: 3, quantity: 4 });
    expect(result.cart.lines.map((l) => l.quantity)).toEqual([1, 7, 4]);
    result = await kit.checkout.changeCart({ ...asShopper(shop.subdomain, token), variantId: ids[0], quantity: 0 });
    expect(result.cart.lines.map((l) => l.variantId)).toEqual([ids[1], ids[2]]);
  });

  it('refuses a line that is not in the cart, and a bad quantity', async () => {
    const { token, ids } = await cartOfThree();
    const change = (input: { variantId?: string | undefined; line?: number | undefined; quantity: number }): Promise<CartResult> => kit.checkout.changeCart({ ...asShopper(shop.subdomain, token), ...input });
    expect(await refusedWith(change({ variantId: '99999999-9999-4999-8999-999999999999', quantity: 1 }))).toBe('checkout.line_not_found');
    expect(await refusedWith(change({ line: 4, quantity: 1 }))).toBe('checkout.line_not_found');
    expect(await refusedWith(change({ line: 0, quantity: 1 }))).toBe('checkout.line_not_found');
    expect(await refusedWith(change({ quantity: 1 }))).toBe('checkout.line_not_found');
    expect(await refusedWith(change({ variantId: ids[0], quantity: -1 }))).toBe('checkout.quantity_invalid');
    expect(await refusedWith(change({ variantId: ids[0], quantity: 1001 }))).toBe('checkout.quantity_invalid');
    expect(await refusedWith(kit.checkout.changeCart({ ...asShopper(shop.subdomain, undefined), variantId: ids[0], quantity: 1 }))).toBe('checkout.line_not_found');
  });

  it('updates every line by position, the way the theme\'s update form posts', async () => {
    const { token, ids } = await cartOfThree();
    const result = await kit.checkout.updateCart({ ...asShopper(shop.subdomain, token), updates: [3, 0, 2] });
    expect(result.cart.lines.map((l) => [l.variantId, l.quantity])).toEqual([[ids[0], 3], [ids[2], 2]]);
  });

  it('refuses an update that names another number of lines than the cart has', async () => {
    const { token } = await cartOfThree();
    expect(await refusedWith(kit.checkout.updateCart({ ...asShopper(shop.subdomain, token), updates: [1, 1] }))).toBe('checkout.cart_changed');
    expect(await refusedWith(kit.checkout.updateCart({ ...asShopper(shop.subdomain, token), updates: [1, 1, 1, 1] }))).toBe('checkout.cart_changed');
    expect(await refusedWith(kit.checkout.updateCart({ ...asShopper(shop.subdomain, token), updates: [1, -1, 1] }))).toBe('checkout.quantity_invalid');
    expect((await kit.checkout.readCart(asShopper(shop.subdomain, token))).cart.lines.map((l) => l.quantity)).toEqual([1, 1, 1]);
  });
});

describe('reading the cart', () => {
  it('answers an empty cart to a shopper who has none, and creates nothing', async () => {
    const before = await kit.h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM carts');
    const read = await kit.checkout.readCart(asShopper(shop.subdomain, undefined));
    expect(read.token).toBeUndefined();
    expect(read.cart).toMatchObject({ lines: [], itemCount: 0, subtotalMinor: '0', notices: [], currency: 'SAR' });
    expect(await kit.checkout.readCart(asShopper(shop.subdomain, 'AAAAAAAAAAAAAAAAAAAAAA'))).toMatchObject({ token: undefined });
    expect(await kit.checkout.readCart(asShopper(shop.subdomain, "'; DROP TABLE carts; --"))).toMatchObject({ token: undefined });
    const after = await kit.h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM carts');
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });

  it('removes a line whose product was archived, and says so with a code', async () => {
    const keep = await kit.variant(shop, { priceMinor: 100n });
    const gone = await kit.variant(shop, { priceMinor: 100n });
    let token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: keep.variantId, quantity: 1 }));
    token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, token), variantId: gone.variantId, quantity: 2 }));
    await kit.catalog.archiveProduct(shop.actor, gone.productId);
    const read = await kit.checkout.readCart(asShopper(shop.subdomain, token));
    expect(read.cart.lines.map((l) => l.variantId)).toEqual([keep.variantId]);
    expect(read.cart.notices).toEqual([{ code: 'checkout.cart_line_removed_unavailable', variantId: gone.variantId, titleAr: 'قميص', titleEn: 'Shirt' }]);
    expect(read.cart.subtotalMinor).toBe('100');
    // The line is really gone: the next read has nothing more to say.
    expect((await kit.checkout.readCart(asShopper(shop.subdomain, token))).cart.notices).toEqual([]);
  });

  it('removes a line that sold out, and keeps one whose stock is not tracked', async () => {
    const tracked = await kit.variant(shop, { priceMinor: 100n, stock: 5 });
    const untracked = await kit.variant(shop, { priceMinor: 100n });
    let token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: tracked.variantId, quantity: 1 }));
    token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, token), variantId: untracked.variantId, quantity: 1 }));
    await kit.catalog.setStock(shop.actor, { variantId: tracked.variantId, available: 0 });
    const read = await kit.checkout.readCart(asShopper(shop.subdomain, token));
    expect(read.cart.lines.map((l) => l.variantId)).toEqual([untracked.variantId]);
    expect(read.cart.notices.map((n) => n.code)).toEqual(['checkout.cart_line_removed_sold_out']);
  });

  it('goes away with a variant that the merchant deletes', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    const token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: v.variantId, quantity: 1 }));
    await kit.h.td.admin.query('DELETE FROM catalog_products WHERE id = $1', [v.productId]);
    expect((await kit.checkout.readCart(asShopper(shop.subdomain, token))).cart).toMatchObject({ lines: [], notices: [] });
  });
});

describe('isolation between stores', () => {
  it('does not open a cart in another store with a token it was never given', async () => {
    const other = await kit.newMerchant();
    const mine = await kit.variant(shop, { priceMinor: 100n });
    const token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: mine.variantId, quantity: 1 }));
    const there = await kit.checkout.readCart(asShopper(other.subdomain, token));
    expect(there.token).toBeUndefined();
    expect(there.cart.lines).toEqual([]);
  });

  it('refuses a variant of another store, as if it did not exist', async () => {
    const other = await kit.newMerchant();
    const theirs = await kit.variant(other, { priceMinor: 100n });
    expect(await refusedWith(kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: theirs.variantId, quantity: 1 }))).toBe('checkout.variant_unknown');
  });

  it('cannot hold a cart line of one store on a variant of another, whatever the code does', async () => {
    const other = await kit.newMerchant();
    const mine = await kit.variant(shop, { priceMinor: 100n });
    const theirs = await kit.variant(other, { priceMinor: 100n });
    const token = tokenOf(await kit.checkout.addToCart({ ...asShopper(shop.subdomain, undefined), variantId: mine.variantId, quantity: 1 }));
    const cart = await kit.h.td.admin.query<{ id: string }>('SELECT id FROM carts WHERE token_hash = $1', [createHash('sha256').update(token).digest('hex')]);
    await expect(
      kit.h.td.admin.query('INSERT INTO cart_lines (store_id, cart_id, variant_id, quantity) VALUES ($1, $2, $3, 1)', [shop.storeId, cart.rows[0]?.id, theirs.variantId]),
    ).rejects.toMatchObject({ constraint: 'cart_lines_variant_fkey' });
  });

  it('serves only stores the storefront serves', async () => {
    const closed = await kit.newMerchant();
    await kit.h.td.admin.query("UPDATE stores SET status = 'suspended', suspended_at = now() WHERE id = $1", [closed.storeId]);
    expect(await refusedWith(kit.checkout.readCart(asShopper(closed.subdomain, undefined)))).toBe('store.not_found');
    expect(await refusedWith(kit.checkout.readCart(asShopper('no-such-store', undefined)))).toBe('store.not_found');
  });
});

describe('the delivery zones a shopper may choose from', () => {
  it('lists the store\'s active zones and no one else\'s', async () => {
    const mine = await kit.newMerchant();
    const other = await kit.newMerchant();
    await kit.checkout.createZone(mine.actor, { nameEn: 'North', feeMinor: '500' });
    await kit.checkout.createZone(mine.actor, { nameEn: 'South', feeMinor: '900', active: false });
    await kit.checkout.createZone(other.actor, { nameEn: 'Theirs', feeMinor: '100' });
    const zones = await kit.checkout.activeZones(mine.subdomain);
    expect(zones.map((z) => z.nameEn)).toEqual(['North']);
    expect(await refusedWith(kit.checkout.activeZones('no-such-store'))).toBe('store.not_found');
  });
});

const capTo = (storeId: string, cap: number): Promise<unknown> => kit.h.td.admin.query('INSERT INTO order_settings (store_id, line_quantity_cap) VALUES ($1, $2) ON CONFLICT (store_id) DO UPDATE SET line_quantity_cap = $2', [storeId, cap]);

describe('a line is held to what an order may hold (audit round 5)', () => {
  it('brings 50 down to the per-line cap of 10, in the answer and in the cart, and says so on the first read', async () => {
    const merchant = await kit.newMerchant();
    await capTo(merchant.storeId, 10);
    const v = await kit.variant(merchant, { priceMinor: 100n });
    const added = await kit.checkout.addToCart({ ...asShopper(merchant.subdomain, undefined), variantId: v.variantId, quantity: 50 });
    expect(added.cart.lines[0]?.quantity).toBe(10);
    expect(added.cart.subtotalMinor).toBe('1000');
    expect(added.cart.notices).toMatchObject([{ code: 'checkout.cart_quantity_capped', variantId: v.variantId, max: 10 }]);
    // The browser that was redirected after the change reads the page: the notice is still there for it, once.
    const token = tokenOf(added);
    const page = await kit.checkout.readCart(asShopper(merchant.subdomain, token));
    expect(page.cart.lines[0]?.quantity).toBe(10);
    expect(page.cart.notices.map((n) => n.code)).toEqual(['checkout.cart_quantity_capped']);
    expect((await kit.checkout.readCart(asShopper(merchant.subdomain, token))).cart.notices).toEqual([]);
    const stored = await kit.h.td.admin.query<{ quantity: number }>('SELECT quantity FROM cart_lines WHERE store_id = $1', [merchant.storeId]);
    expect(stored.rows.map((r) => r.quantity)).toEqual([10]);
  });

  it('holds a change and an update to it too, and a line within it is left alone', async () => {
    const merchant = await kit.newMerchant();
    await capTo(merchant.storeId, 5);
    const v = await kit.variant(merchant, { priceMinor: 100n });
    const token = tokenOf(await kit.checkout.addToCart({ ...asShopper(merchant.subdomain, undefined), variantId: v.variantId, quantity: 5 }));
    expect((await kit.checkout.readCart(asShopper(merchant.subdomain, token))).cart.notices).toEqual([]);
    const changed = await kit.checkout.changeCart({ ...asShopper(merchant.subdomain, token), variantId: v.variantId, quantity: 40 });
    expect(changed.cart.lines[0]?.quantity).toBe(5);
    expect(changed.cart.notices.map((n) => n.code)).toEqual(['checkout.cart_quantity_capped']);
    const updated = await kit.checkout.updateCart({ ...asShopper(merchant.subdomain, token), updates: [99] });
    expect(updated.cart.lines[0]?.quantity).toBe(5);
    expect((await kit.checkout.readCart(asShopper(merchant.subdomain, token))).cart.lines[0]?.quantity).toBe(5);
  });

  it('holds a tracked variant to its stock when that is less than the cap', async () => {
    const merchant = await kit.newMerchant();
    await capTo(merchant.storeId, 10);
    const v = await kit.variant(merchant, { priceMinor: 100n, stock: 3 });
    const added = await kit.checkout.addToCart({ ...asShopper(merchant.subdomain, undefined), variantId: v.variantId, quantity: 8 });
    expect(added.cart.lines[0]?.quantity).toBe(3);
    expect(added.cart.notices).toMatchObject([{ code: 'checkout.cart_quantity_capped', max: 3 }]);
  });

  it('uses the default cap of 10 when the merchant never set one', async () => {
    const merchant = await kit.newMerchant();
    const v = await kit.variant(merchant, { priceMinor: 100n });
    const added = await kit.checkout.addToCart({ ...asShopper(merchant.subdomain, undefined), variantId: v.variantId, quantity: 50 });
    expect(added.cart.lines[0]?.quantity).toBe(10);
  });
});
