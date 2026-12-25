// CAT-20: a product with pre-order on is sold at zero stock, and says when it is expected; with it off, an empty shelf refuses as before.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import type { CartRequest } from '../../src/modules/checkout/index.ts';
import { createCheckoutHold } from '../../src/modules/checkout/index.ts';
import { postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createHttpKit, type HttpKit, type Merchant } from './http-kit.ts';

let kit: HttpKit;
let shop: Merchant;
let zoneId: string;

beforeAll(async () => {
  kit = await createHttpKit();
  shop = await kit.newMerchant();
  zoneId = await kit.zone(shop);
});

afterAll(async () => {
  await kit.close();
});

const shopper = (token: string | undefined): CartRequest => ({ subdomain: shop.subdomain, token });

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'accepted';
}

async function holdQuote(variantId: string, quantity: number) {
  const holder = createCheckoutHold({ data: postgresHoldData, clock: kit.h.clock });
  return kit.h.td.db.withStore(shop.storeId, (tx) => holder.on(tx, shop.storeId).priceAndHold(randomUUID(), { lines: [{ variantId, quantity }], zoneId, paymentMethod: 'manual' }));
}

describe('a product with pre-order on', () => {
  it('goes into the cart and prices at zero stock, and carries its expected date', async () => {
    const made = await kit.variant(shop, { priceMinor: 900n, stock: 0 });
    await kit.catalog.updateProduct(shop.actor, made.productId, { preorder: true, preorderExpectedOn: '2027-01-15' });
    const added = await kit.checkout.addToCart({ ...shopper(undefined), variantId: made.variantId, quantity: 3 });
    expect(added.cart.lines[0]).toMatchObject({ quantity: 3, preorder: true, preorderExpectedOn: '2027-01-15' });
    const read = await kit.checkout.readCart(shopper(added.token));
    expect(read.cart.lines).toHaveLength(1);
    expect(read.cart.notices).toEqual([]);
    expect((await holdQuote(made.variantId, 3)).totalMinor).toBeGreaterThan(0n);
  });

  it('is not capped by what is on the shelf', async () => {
    const made = await kit.variant(shop, { priceMinor: 900n, stock: 2 });
    await kit.catalog.updateProduct(shop.actor, made.productId, { preorder: true });
    const added = await kit.checkout.addToCart({ ...shopper(undefined), variantId: made.variantId, quantity: 6 });
    expect((await kit.checkout.readCart(shopper(added.token))).cart.lines[0]?.quantity).toBe(6);
  });
});

describe('a product with pre-order off', () => {
  it('refuses an empty shelf, and drops a line whose shelf emptied', async () => {
    const made = await kit.variant(shop, { priceMinor: 900n, stock: 0 });
    expect(await codeOf(kit.checkout.addToCart({ ...shopper(undefined), variantId: made.variantId, quantity: 1 }))).toBe('checkout.sold_out');
    const stocked = await kit.variant(shop, { priceMinor: 900n, stock: 5 });
    const added = await kit.checkout.addToCart({ ...shopper(undefined), variantId: stocked.variantId, quantity: 1 });
    await kit.catalog.setStock(shop.actor, { variantId: stocked.variantId, available: 0 });
    const read = await kit.checkout.readCart(shopper(added.token));
    expect(read.cart.lines).toHaveLength(0);
    expect(read.cart.notices[0]?.code).toBe('checkout.cart_line_removed_sold_out');
  });

  it('stops selling past the shelf the moment pre-order is switched off', async () => {
    const made = await kit.variant(shop, { priceMinor: 900n, stock: 0 });
    await kit.catalog.updateProduct(shop.actor, made.productId, { preorder: true });
    const added = await kit.checkout.addToCart({ ...shopper(undefined), variantId: made.variantId, quantity: 2 });
    await kit.catalog.updateProduct(shop.actor, made.productId, { preorder: false });
    const read = await kit.checkout.readCart(shopper(added.token));
    expect(read.cart.lines).toHaveLength(0);
    expect(read.cart.notices[0]?.code).toBe('checkout.cart_line_removed_sold_out');
  });
});
