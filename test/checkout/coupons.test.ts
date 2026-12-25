// ORD-18: a coupon's use limit and expiry refuse, the count comes back when an
// order ends, exactly once, and two orders racing for the last use give exactly
// one winner. The contenders are real concurrent transactions on separate
// connections, many rounds over (spec 10.1, 10.2).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import type { QuoteRequest } from '../../src/modules/checkout/domain/quote.ts';
import { createCheckoutRig, heldUses, makeVariant, seedCoupon, seedZone, type CheckoutRig, type CheckoutShop, type MadeVariant } from './kit.ts';

let rig: CheckoutRig;
let shop: CheckoutShop;
let zoneId: string;
let variant: MadeVariant;

beforeAll(async () => {
  rig = await createCheckoutRig();
  shop = await rig.newShop();
  zoneId = await seedZone(rig, shop, { feeMinor: 0n });
  variant = await makeVariant(rig, shop, { priceMinor: 10000n });
});

afterAll(async () => {
  await rig.close();
});

function request(couponCode: string): QuoteRequest {
  return { lines: [{ variantId: variant.variantId, quantity: 1 }], zoneId, paymentMethod: 'manual', couponCode };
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

describe('ORD-18: the limit', () => {
  it('counts a use when an order holds the coupon, and refuses the use after the limit', async () => {
    const id = await seedCoupon(rig, shop, { code: 'TWICE', kind: 'percent', percent: '10', maxUses: 2 });
    await rig.priceAndHold(shop, randomUUID(), request('TWICE'));
    expect(await heldUses(rig, id)).toBe(1);
    await rig.priceAndHold(shop, randomUUID(), request('TWICE'));
    expect(await heldUses(rig, id)).toBe(2);
    expect(await refusedWith(rig.priceAndHold(shop, randomUUID(), request('TWICE')))).toBe('checkout.coupon_used_up');
    expect(await heldUses(rig, id)).toBe(2);
  });

  it('gives the use back when the order ends, and the next order may take it', async () => {
    const id = await seedCoupon(rig, shop, { code: 'ONCE', kind: 'fixed', amountMinor: 1000n, maxUses: 1 });
    const first = randomUUID();
    await rig.priceAndHold(shop, first, request('ONCE'));
    expect(await refusedWith(rig.priceAndHold(shop, randomUUID(), request('ONCE')))).toBe('checkout.coupon_used_up');
    await rig.releaseHold(shop, first);
    expect(await heldUses(rig, id)).toBe(0);
    await rig.priceAndHold(shop, randomUUID(), request('ONCE'));
    expect(await heldUses(rig, id)).toBe(1);
  });

  it('gives a use back exactly once, however often the release is called', async () => {
    const id = await seedCoupon(rig, shop, { code: 'EXACT', kind: 'percent', percent: '5', maxUses: 1 });
    const first = randomUUID();
    await rig.priceAndHold(shop, first, request('EXACT'));
    await rig.releaseHold(shop, first);
    await rig.releaseHold(shop, first);
    await rig.releaseHold(shop, first);
    // A count that went down three times would now allow three uses.
    await rig.priceAndHold(shop, randomUUID(), request('EXACT'));
    expect(await refusedWith(rig.priceAndHold(shop, randomUUID(), request('EXACT')))).toBe('checkout.coupon_used_up');
    expect(await heldUses(rig, id)).toBe(1);
  });

  it('lets many concurrent releases of one order give back one use', async () => {
    const id = await seedCoupon(rig, shop, { code: 'MANY', kind: 'percent', percent: '5', maxUses: 3 });
    const orders = [randomUUID(), randomUUID(), randomUUID()];
    for (const order of orders) await rig.priceAndHold(shop, order, request('MANY'));
    const first = orders[0];
    if (first === undefined) throw new Error('no order');
    await Promise.all(Array.from({ length: 6 }, () => rig.releaseHold(shop, first)));
    expect(await heldUses(rig, id)).toBe(2);
  });

  it('ignores the release of an order that holds nothing, or of another store\'s order', async () => {
    const id = await seedCoupon(rig, shop, { code: 'STAY', kind: 'percent', percent: '5', maxUses: 1 });
    const order = randomUUID();
    await rig.priceAndHold(shop, order, request('STAY'));
    await rig.releaseHold(shop, randomUUID());
    const other = await rig.newShop();
    await rig.releaseHold(other, order);
    expect(await heldUses(rig, id)).toBe(1);
  });

  it('holds a coupon at most once for one order', async () => {
    await seedCoupon(rig, shop, { code: 'DOUBLE', kind: 'percent', percent: '5' });
    const order = randomUUID();
    await rig.priceAndHold(shop, order, request('DOUBLE'));
    expect(await refusedWith(rig.priceAndHold(shop, order, request('DOUBLE')))).toBe('checkout.coupon_already_held');
  });

  it('does not count an order that holds no coupon', async () => {
    const id = await seedCoupon(rig, shop, { code: 'IDLE', kind: 'percent', percent: '5', maxUses: 1 });
    const quote = await rig.priceAndHold(shop, randomUUID(), { lines: [{ variantId: variant.variantId, quantity: 1 }], zoneId, paymentMethod: 'manual' });
    expect(quote.couponId).toBeNull();
    expect(await heldUses(rig, id)).toBe(0);
  });
});

describe('ORD-18: two orders racing for the last use', () => {
  it('gives exactly one success, over many rounds', async () => {
    for (let round = 0; round < 25; round += 1) {
      const id = await seedCoupon(rig, shop, { code: `LAST${round}`, kind: 'percent', percent: '10', maxUses: 1 });
      const results = await Promise.all([
        refusedWith(rig.priceAndHold(shop, randomUUID(), request(`last${round}`))),
        refusedWith(rig.priceAndHold(shop, randomUUID(), request(`LAST${round}`))),
      ]);
      expect(results.toSorted(), `round ${round}`).toEqual(['accepted', 'checkout.coupon_used_up']);
      expect(await heldUses(rig, id)).toBe(1);
    }
  });

  it('lets exactly N of many orders win when N uses are left', async () => {
    const id = await seedCoupon(rig, shop, { code: 'THREELEFT', kind: 'percent', percent: '10', maxUses: 3 });
    const results = await Promise.all(Array.from({ length: 9 }, () => refusedWith(rig.priceAndHold(shop, randomUUID(), request('THREELEFT')))));
    expect(results.filter((r) => r === 'accepted')).toHaveLength(3);
    expect(results.filter((r) => r === 'checkout.coupon_used_up')).toHaveLength(6);
    expect(await heldUses(rig, id)).toBe(3);
  });

  it('makes the second order wait for the first one\'s transaction, then refuses it', async () => {
    await seedCoupon(rig, shop, { code: 'WAIT', kind: 'percent', percent: '10', maxUses: 1 });
    let second: Promise<string> | undefined;
    const first = rig.inTransaction(shop, async (tx) => {
      await rig.hold.on(tx, shop.storeId).priceAndHold(randomUUID(), request('WAIT'));
      // The first order has not committed: the second one starts now on its own connection.
      second = refusedWith(rig.priceAndHold(shop, randomUUID(), request('WAIT')));
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    await first;
    expect(await second).toBe('checkout.coupon_used_up');
  });
});

describe('ORD-18: the date', () => {
  it('refuses a coupon at and after its expiry, by the injected clock', async () => {
    const start = rig.clock.now();
    const expiresAt = new Date(start.getTime() + 60_000);
    await seedCoupon(rig, shop, { code: 'SOON', kind: 'percent', percent: '10', expiresAt });
    await rig.priceAndHold(shop, randomUUID(), request('SOON'));
    rig.clock.set(new Date(expiresAt.getTime() - 1));
    await rig.priceAndHold(shop, randomUUID(), request('SOON'));
    rig.clock.set(expiresAt);
    expect(await refusedWith(rig.priceAndHold(shop, randomUUID(), request('SOON')))).toBe('checkout.coupon_expired');
    rig.clock.set(new Date(expiresAt.getTime() + 86_400_000));
    expect(await refusedWith(rig.priceAndHold(shop, randomUUID(), request('SOON')))).toBe('checkout.coupon_expired');
    rig.clock.set(start);
  });

  it('does not count a refused order', async () => {
    const id = await seedCoupon(rig, shop, { code: 'PAST', kind: 'percent', percent: '10', expiresAt: new Date(rig.clock.now().getTime() - 1) });
    expect(await refusedWith(rig.priceAndHold(shop, randomUUID(), request('PAST')))).toBe('checkout.coupon_expired');
    expect(await heldUses(rig, id)).toBe(0);
  });
});

describe('the coupon code', () => {
  it('is matched without regard to case or surrounding spaces', async () => {
    await seedCoupon(rig, shop, { code: 'Summer-25', kind: 'percent', percent: '10' });
    for (const typed of ['summer-25', 'SUMMER-25', '  Summer-25 ']) {
      expect((await rig.priceAndHold(shop, randomUUID(), request(typed))).discountMinor, typed).toBe(1000n);
    }
  });

  it('is refused when unknown, and a blank one means no coupon', async () => {
    expect(await refusedWith(rig.priceAndHold(shop, randomUUID(), request('NOPE')))).toBe('checkout.coupon_unknown');
    const quote = await rig.priceAndHold(shop, randomUUID(), request('   '));
    expect(quote.couponId).toBeNull();
  });

  it('cannot be another store\'s coupon', async () => {
    const other = await rig.newShop();
    await seedCoupon(rig, other, { code: 'THEIRS', kind: 'percent', percent: '50' });
    expect(await refusedWith(rig.priceAndHold(shop, randomUUID(), request('THEIRS')))).toBe('checkout.coupon_unknown');
  });
});
