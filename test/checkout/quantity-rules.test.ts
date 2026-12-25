// CAT-18: how much of a product one line may hold. A product sold by weight counts a whole unit (grams) in steps; a product may
// set its own least and most per order line, which stand above the merchant's per-line cap; the cart and the hold keep to them.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import type { CartRequest, CartResult } from '../../src/modules/checkout/index.ts';
import type { UpdateProductInput } from '../../src/modules/catalog/application/products.ts';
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

const tokenOf = (result: CartResult): string => result.token ?? '';

async function product(rules: UpdateProductInput, spec: { stock?: number } = {}) {
  const made = await kit.variant(shop, { priceMinor: 100n, ...spec });
  await kit.catalog.updateProduct(shop.actor, made.productId, rules);
  return made;
}

const add = (variantId: string, quantity: number, token?: string) => kit.checkout.addToCart({ ...shopper(token), variantId, quantity });

async function holdQuote(variantId: string, quantity: number) {
  const { createCheckoutHold } = await import('../../src/modules/checkout/index.ts');
  const { postgresHoldData } = await import('../../src/modules/checkout/infra/postgres-checkout.ts');
  const holder = createCheckoutHold({ data: postgresHoldData, clock: kit.h.clock });
  return kit.h.td.db.withStore(shop.storeId, (tx) => holder.on(tx, shop.storeId).priceAndHold(randomUUID(), { lines: [{ variantId, quantity }], zoneId, paymentMethod: 'manual' }));
}

describe('a product sold by weight', () => {
  const rules: UpdateProductInput = { soldByWeight: true, unitAr: 'غرام', unitEn: 'g', quantityStep: 250, minQuantity: 250, maxQuantity: 5000 };

  it('takes whole steps from the least to the most, in grams', async () => {
    const made = await product(rules);
    const first = await add(made.variantId, 750);
    expect(first.cart.lines[0]).toMatchObject({ quantity: 750, unitAr: 'غرام', unitEn: 'g', quantityStep: 250, minQuantity: 250, maxQuantity: 5000 });
    expect(first.cart.lines[0]?.lineTotalMinor).toBe('75000');
    expect((await add(made.variantId, 250, tokenOf(first))).cart.lines[0]?.quantity).toBe(1000);
  });

  it('refuses a quantity below the least, off the step, or past the most', async () => {
    const made = await product(rules);
    expect(await codeOf(add(made.variantId, 100))).toBe('checkout.quantity_below_min');
    expect(await codeOf(add(made.variantId, 300))).toBe('checkout.quantity_step');
    expect(await codeOf(add(made.variantId, 5250))).toBe('checkout.quantity_invalid');
    const token = tokenOf(await add(made.variantId, 4000));
    expect(await codeOf(add(made.variantId, 1250, token))).toBe('checkout.quantity_invalid');
    expect(await codeOf(kit.checkout.changeCart({ ...shopper(token), variantId: made.variantId, quantity: 4100 }))).toBe('checkout.quantity_step');
  });

  it('is priced per unit by the hold and keeps its unit on the quote line', async () => {
    const made = await product(rules);
    const quote = await holdQuote(made.variantId, 1500);
    expect(quote.lines[0]).toMatchObject({ quantity: 1500, lineTotalMinor: 150000n, unitAr: 'غرام', unitEn: 'g' });
    expect(await codeOf(holdQuote(made.variantId, 1400))).toBe('checkout.quantity_step');
    expect(await codeOf(holdQuote(made.variantId, 5250))).toBe('checkout.quantity_above_max');
  });

  it('is brought down to the stock in whole steps, and removed when the stock is below the least', async () => {
    const made = await product(rules, { stock: 1100 });
    const token = tokenOf(await add(made.variantId, 1000));
    await kit.catalog.setStock(shop.actor, { variantId: made.variantId, available: 600 });
    const capped = await kit.checkout.readCart(shopper(token));
    expect(capped.cart.lines[0]?.quantity).toBe(500);
    expect(capped.cart.notices[0]).toMatchObject({ code: 'checkout.cart_quantity_capped', max: 500 });
    await kit.catalog.setStock(shop.actor, { variantId: made.variantId, available: 200 });
    const gone = await kit.checkout.readCart(shopper(token));
    expect(gone.cart.lines).toHaveLength(0);
    expect(gone.cart.notices[0]?.code).toBe('checkout.cart_line_removed_sold_out');
  });
});

describe('a limit of its own per order line', () => {
  it('lets a product take more than the merchant\'s cap, and stops at its own most', async () => {
    const made = await product({ maxQuantity: 40 });
    const token = tokenOf(await add(made.variantId, 30));
    expect((await kit.checkout.readCart(shopper(token))).cart.lines[0]).toMatchObject({ quantity: 30, maxQuantity: 40 });
    expect((await holdQuote(made.variantId, 40)).lines[0]?.quantity).toBe(40);
    expect(await codeOf(holdQuote(made.variantId, 41))).toBe('checkout.quantity_above_max');
  });

  it('lowers a line above its own most, and says so', async () => {
    const made = await product({ maxQuantity: 3 });
    const token = tokenOf(await add(made.variantId, 5));
    const read = await kit.checkout.readCart(shopper(token));
    expect(read.cart.lines[0]?.quantity).toBe(3);
    expect(read.cart.notices[0]).toMatchObject({ code: 'checkout.cart_quantity_capped', max: 3 });
  });

  it('refuses a quantity under the product\'s least', async () => {
    const made = await product({ minQuantity: 3 });
    expect(await codeOf(add(made.variantId, 2))).toBe('checkout.quantity_below_min');
    expect((await add(made.variantId, 3)).cart.lines[0]?.quantity).toBe(3);
    expect(await codeOf(holdQuote(made.variantId, 2))).toBe('checkout.quantity_below_min');
  });

  it('keeps the merchant\'s per-line cap for a product that sets no limit', async () => {
    const made = await product({});
    expect(await codeOf(holdQuote(made.variantId, 11))).toBe('checkout.quantity_above_max');
    expect((await holdQuote(made.variantId, 10)).lines[0]?.quantity).toBe(10);
  });
});
