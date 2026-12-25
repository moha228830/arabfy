// What `priceAndHold` refuses, and isolation between stores (spec 10.1, 7.1):
// every refusal is an AppError with a stable checkout code and nothing is held.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import type { QuoteRequest } from '../../src/modules/checkout/domain/quote.ts';
import { archive, createCheckoutRig, heldUses, makeVariant, seedCoupon, seedZone, type CheckoutRig } from './kit.ts';

let rig: CheckoutRig;

beforeAll(async () => {
  rig = await createCheckoutRig();
});

afterAll(async () => {
  await rig.close();
});

async function refusal(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

function request(variantId: string, zoneId: string, extra: Partial<QuoteRequest> = {}): QuoteRequest {
  return { lines: [{ variantId, quantity: 1 }], zoneId, paymentMethod: 'manual', ...extra };
}

describe('zones', () => {
  it('refuses a store with no zone at all', async () => {
    const shop = await rig.newShop();
    const variant = await makeVariant(rig, shop, { priceMinor: 1000n });
    const error = await refusal(rig.priceAndHold(shop, randomUUID(), request(variant.variantId, randomUUID())));
    expect([error.kind, error.code]).toEqual(['invalid', 'checkout.no_zones']);
  });

  it('refuses a zone the store does not have', async () => {
    const shop = await rig.newShop();
    await seedZone(rig, shop, { feeMinor: 0n });
    const variant = await makeVariant(rig, shop, { priceMinor: 1000n });
    const error = await refusal(rig.priceAndHold(shop, randomUUID(), request(variant.variantId, randomUUID())));
    expect([error.kind, error.code]).toEqual(['invalid', 'checkout.zone_unknown']);
  });

  it('refuses a zone that is switched off, and a store whose zones are all off', async () => {
    const shop = await rig.newShop();
    const off = await seedZone(rig, shop, { feeMinor: 0n, active: false });
    const variant = await makeVariant(rig, shop, { priceMinor: 1000n });
    expect((await refusal(rig.priceAndHold(shop, randomUUID(), request(variant.variantId, off)))).code).toBe('checkout.no_zones');
    await seedZone(rig, shop, { feeMinor: 0n });
    expect((await refusal(rig.priceAndHold(shop, randomUUID(), request(variant.variantId, off)))).code).toBe('checkout.zone_unknown');
  });

  it('refuses another store\'s zone', async () => {
    const shop = await rig.newShop();
    const other = await rig.newShop();
    await seedZone(rig, shop, { feeMinor: 0n });
    const theirs = await seedZone(rig, other, { feeMinor: 0n });
    const variant = await makeVariant(rig, shop, { priceMinor: 1000n });
    expect((await refusal(rig.priceAndHold(shop, randomUUID(), request(variant.variantId, theirs)))).code).toBe('checkout.zone_unknown');
  });
});

describe('products', () => {
  it('refuses a product that was archived', async () => {
    const shop = await rig.newShop();
    const zone = await seedZone(rig, shop, { feeMinor: 0n });
    const variant = await makeVariant(rig, shop, { priceMinor: 1000n });
    await archive(rig, shop, variant);
    const error = await refusal(rig.priceAndHold(shop, randomUUID(), request(variant.variantId, zone)));
    expect([error.kind, error.code]).toEqual(['conflict', 'checkout.product_unavailable']);
  });

  it('refuses a product that was never published', async () => {
    const shop = await rig.newShop();
    const zone = await seedZone(rig, shop, { feeMinor: 0n });
    const variant = await makeVariant(rig, shop, { priceMinor: 1000n, publish: false });
    expect((await refusal(rig.priceAndHold(shop, randomUUID(), request(variant.variantId, zone)))).code).toBe('checkout.product_unavailable');
  });

  it('refuses a variant of another store, as if it did not exist', async () => {
    const shop = await rig.newShop();
    const other = await rig.newShop();
    const zone = await seedZone(rig, shop, { feeMinor: 0n });
    const theirs = await makeVariant(rig, other, { priceMinor: 1000n });
    const error = await refusal(rig.priceAndHold(shop, randomUUID(), request(theirs.variantId, zone)));
    expect([error.kind, error.code]).toEqual(['invalid', 'checkout.variant_unknown']);
  });

  it('refuses a variant that does not exist at all', async () => {
    const shop = await rig.newShop();
    const zone = await seedZone(rig, shop, { feeMinor: 0n });
    expect((await refusal(rig.priceAndHold(shop, randomUUID(), request(randomUUID(), zone)))).code).toBe('checkout.variant_unknown');
  });

  it('refuses a variant named twice, and an empty or oversized list of lines', async () => {
    const shop = await rig.newShop();
    const zone = await seedZone(rig, shop, { feeMinor: 0n });
    const variant = await makeVariant(rig, shop, { priceMinor: 1000n });
    const twice = { lines: [{ variantId: variant.variantId, quantity: 1 }, { variantId: variant.variantId, quantity: 2 }], zoneId: zone, paymentMethod: 'manual' } as const;
    expect((await refusal(rig.priceAndHold(shop, randomUUID(), twice))).code).toBe('checkout.lines_duplicate');
    expect((await refusal(rig.priceAndHold(shop, randomUUID(), { lines: [], zoneId: zone, paymentMethod: 'manual' }))).code).toBe('checkout.cart_empty');
    const many = Array.from({ length: 101 }, () => ({ variantId: randomUUID(), quantity: 1 }));
    expect((await refusal(rig.priceAndHold(shop, randomUUID(), { lines: many, zoneId: zone, paymentMethod: 'manual' }))).code).toBe('checkout.too_many_lines');
  });

  it('is not about stock: a sold-out variant is priced, the stock moves in orders\' own step', async () => {
    const shop = await rig.newShop();
    const zone = await seedZone(rig, shop, { feeMinor: 0n });
    const variant = await makeVariant(rig, shop, { priceMinor: 1000n, stock: 0 });
    expect((await rig.priceAndHold(shop, randomUUID(), request(variant.variantId, zone))).totalMinor).toBe(1000n);
  });
});

describe('a refusal holds nothing', () => {
  it('leaves the coupon untouched when the zone is wrong', async () => {
    const shop = await rig.newShop();
    await seedZone(rig, shop, { feeMinor: 0n });
    const coupon = await seedCoupon(rig, shop, { code: 'KEEP', kind: 'percent', percent: '10', maxUses: 1 });
    const variant = await makeVariant(rig, shop, { priceMinor: 1000n });
    await refusal(rig.priceAndHold(shop, randomUUID(), request(variant.variantId, randomUUID(), { couponCode: 'KEEP' })));
    expect(await heldUses(rig, coupon)).toBe(0);
  });

  it('rolls the hold back with the order\'s transaction', async () => {
    const shop = await rig.newShop();
    const zone = await seedZone(rig, shop, { feeMinor: 0n });
    const coupon = await seedCoupon(rig, shop, { code: 'BACK', kind: 'percent', percent: '10', maxUses: 1 });
    const variant = await makeVariant(rig, shop, { priceMinor: 1000n });
    await rig
      .inTransaction(shop, async (tx) => {
        await rig.hold.on(tx, shop.storeId).priceAndHold(randomUUID(), request(variant.variantId, zone, { couponCode: 'BACK' }));
        throw new Error('the order failed after the coupon was held');
      })
      .catch(() => undefined);
    expect(await heldUses(rig, coupon)).toBe(0);
    await rig.priceAndHold(shop, randomUUID(), request(variant.variantId, zone, { couponCode: 'BACK' }));
  });
});
