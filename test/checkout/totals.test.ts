// ORD-1, ORD-2, ORD-19: the arithmetic of a quote (spec 10.1), asked of the pure
// function and of the real pricing on Postgres. The order of the steps is part
// of the contract: subtotal, discount, delivery (the free threshold meets the
// subtotal AFTER the discount), then the cash-on-delivery fee.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { formatMoney } from '../../src/kernel/money/money.ts';
import type { CurrencyCode } from '../../src/kernel/money/currencies.ts';
import { computeQuote, type QuoteInput } from '../../src/modules/checkout/domain/totals.ts';
import type { QuotedLine } from '../../src/modules/checkout/domain/quote.ts';
import { createCheckoutRig, makeVariant, seedCoupon, seedZone, type CheckoutRig } from './kit.ts';

function line(unitPriceMinor: bigint, quantity: number, variantId: string = randomUUID()): Omit<QuotedLine, 'lineTotalMinor'> {
  return { variantId, productId: randomUUID(), quantity, unitPriceMinor, titleAr: 'قميص', titleEn: 'Shirt', variantTitleAr: '', variantTitleEn: '', sku: null };
}

const ZONE = randomUUID();
const COUPON = randomUUID();

function input(overrides: Partial<QuoteInput> & { readonly lines: QuoteInput['lines'] }): QuoteInput {
  return {
    currency: 'SAR',
    zone: { id: ZONE, nameAr: 'منطقة', nameEn: 'Zone', feeMinor: 5000n, freeThresholdMinor: null },
    coupon: undefined,
    paymentMethod: 'cod',
    cod: { enabled: true, feeMinor: 1000n },
    ...overrides,
  };
}

function refusal(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('ORD-2: the worked example', () => {
  it('450, a 10% coupon, delivery 50 and a fee of 10 make exactly 465', () => {
    const quote = computeQuote(input({ lines: [line(15000n, 3)], coupon: { id: COUPON, terms: { kind: 'percent', percent: '10' } } }));
    expect(quote.subtotalMinor).toBe(45000n);
    expect(quote.discountMinor).toBe(4500n);
    expect(quote.deliveryMinor).toBe(5000n);
    expect(quote.codFeeMinor).toBe(1000n);
    expect(quote.totalMinor).toBe(46500n);
    expect(formatMoney({ minor: quote.totalMinor, currency: 'SAR' })).toBe('465.00');
    expect(quote.couponId).toBe(COUPON);
    expect(quote.zoneId).toBe(ZONE);
  });

  it('copies each line with its own total', () => {
    const quote = computeQuote(input({ lines: [line(1250n, 4), line(300n, 1)] }));
    expect(quote.lines.map((l) => l.lineTotalMinor)).toEqual([5000n, 300n]);
    expect(quote.subtotalMinor).toBe(5300n);
  });

  it('charges the fee only for cash on delivery, and only when the merchant turned it on', () => {
    const lines = [line(10000n, 1)];
    expect(computeQuote(input({ lines, paymentMethod: 'manual' })).codFeeMinor).toBe(0n);
    expect(computeQuote(input({ lines, cod: { enabled: false, feeMinor: 1000n } })).codFeeMinor).toBe(0n);
    expect(computeQuote(input({ lines })).codFeeMinor).toBe(1000n);
  });

  it('has no discount without a coupon and no coupon id', () => {
    const quote = computeQuote(input({ lines: [line(10000n, 1)] }));
    expect(quote.discountMinor).toBe(0n);
    expect(quote.couponId).toBeNull();
  });
});

describe('ORD-19: the free threshold and the oversized coupon', () => {
  const lines = [line(45000n, 1)];
  const tenPercent = { id: COUPON, terms: { kind: 'percent', percent: '10' } } as const;

  it('compares the threshold with the subtotal AFTER the discount', () => {
    // 450 before the discount reaches 420; after the 10% coupon it is 405 and does not.
    const charged = computeQuote(input({ lines, coupon: tenPercent, zone: { id: ZONE, nameAr: 'منطقة', nameEn: 'Zone', feeMinor: 5000n, freeThresholdMinor: 42000n } }));
    expect(charged.deliveryMinor).toBe(5000n);
    // Without the coupon the same cart reaches the threshold and delivery is free.
    const free = computeQuote(input({ lines, zone: { id: ZONE, nameAr: 'منطقة', nameEn: 'Zone', feeMinor: 5000n, freeThresholdMinor: 42000n } }));
    expect(free.deliveryMinor).toBe(0n);
  });

  it('is free exactly when the discounted subtotal reaches the threshold', () => {
    const at = computeQuote(input({ lines, coupon: tenPercent, zone: { id: ZONE, nameAr: 'منطقة', nameEn: 'Zone', feeMinor: 5000n, freeThresholdMinor: 40500n } }));
    expect(at.deliveryMinor).toBe(0n);
    const above = computeQuote(input({ lines, coupon: tenPercent, zone: { id: ZONE, nameAr: 'منطقة', nameEn: 'Zone', feeMinor: 5000n, freeThresholdMinor: 40501n } }));
    expect(above.deliveryMinor).toBe(5000n);
  });

  it('never makes delivery free when the zone has no threshold', () => {
    expect(computeQuote(input({ lines: [line(99999999n, 1)] })).deliveryMinor).toBe(5000n);
  });

  it('turns a fixed coupon larger than the subtotal into a discount of the subtotal, not below zero', () => {
    const quote = computeQuote(input({ lines: [line(30000n, 1)], coupon: { id: COUPON, terms: { kind: 'fixed', amountMinor: 100000n } } }));
    expect(quote.discountMinor).toBe(30000n);
    // 0 after the discount, plus delivery 50 and the fee 10.
    expect(quote.totalMinor).toBe(6000n);
  });

  it('lets a 100% coupon take the whole subtotal and nothing more', () => {
    const quote = computeQuote(input({ lines: [line(30000n, 1)], coupon: { id: COUPON, terms: { kind: 'percent', percent: '100' } } }));
    expect(quote.discountMinor).toBe(30000n);
    expect(quote.totalMinor).toBe(6000n);
  });
});

function discountOf(currency: CurrencyCode, subtotalMinor: bigint, percent: string): bigint {
  return computeQuote(input({ currency, lines: [line(subtotalMinor, 1)], coupon: { id: COUPON, terms: { kind: 'percent', percent } } })).discountMinor;
}

describe('rounding, half up, to the currency\'s minor unit', () => {
  it('rounds a half up in a two-decimal currency (10.05 less 10% is a discount of 1.01)', () => {
    expect(discountOf('SAR', 1005n, '10')).toBe(101n);
  });

  it('rounds a half up in a three-decimal currency (1.005 KWD at 10% is 0.101)', () => {
    expect(discountOf('KWD', 1005n, '10')).toBe(101n);
  });

  it('rounds below a half down', () => {
    expect(discountOf('SAR', 1004n, '10')).toBe(100n);
  });

  it('reads a fraction of a percent exactly', () => {
    // 2.5% of 0.20 is 0.005: half of a minor unit, rounded up to one.
    expect(discountOf('SAR', 20n, '2.5')).toBe(1n);
    expect(discountOf('SAR', 19n, '2.5')).toBe(0n);
    expect(discountOf('OMR', 12345n, '33.3333')).toBe(4115n);
  });

  it('prints a three-decimal total with three decimals', () => {
    const quote = computeQuote(input({ currency: 'BHD', lines: [line(1500n, 2)], zone: { id: ZONE, nameAr: 'منطقة', nameEn: 'Zone', feeMinor: 500n, freeThresholdMinor: null }, cod: { enabled: false, feeMinor: 0n } }));
    expect(formatMoney({ minor: quote.totalMinor, currency: 'BHD' })).toBe('3.500');
  });
});

describe('what cannot be priced', () => {
  it('refuses an empty cart', () => {
    expect(refusal(() => computeQuote(input({ lines: [] }))).code).toBe('checkout.cart_empty');
  });

  it('refuses a quantity that is not a whole number of one or more', () => {
    for (const quantity of [0, -1, 1.5, Number.NaN, 1001]) {
      expect(refusal(() => computeQuote(input({ lines: [line(100n, quantity)] }))).code, String(quantity)).toBe('checkout.quantity_invalid');
    }
  });
});

describe('ORD-1 and ORD-2 on the real database', () => {
  let rig: CheckoutRig;
  beforeAll(async () => {
    rig = await createCheckoutRig();
  });
  afterAll(async () => {
    await rig.close();
  });

  it('prices from the catalog and ignores any total the browser sent', async () => {
    const shop = await rig.newShop();
    const zone = await seedZone(rig, shop, { feeMinor: 5000n });
    const variant = await makeVariant(rig, shop, { priceMinor: 20000n });
    // What a hostile page posts: its own total, its own prices. The request type has no field for either.
    const hostile = { lines: [{ variantId: variant.variantId, quantity: 1, unitPriceMinor: 1n, priceMinor: 1n }], zoneId: zone, paymentMethod: 'manual', totalMinor: 1n, total: '0.01' } as const;
    const quote = await rig.priceAndHold(shop, randomUUID(), hostile);
    expect(quote.subtotalMinor).toBe(20000n);
    expect(quote.deliveryMinor).toBe(5000n);
    expect(quote.totalMinor).toBe(25000n);
    expect(quote.lines[0]?.unitPriceMinor).toBe(20000n);
  });

  it('reads the price at the moment of the order, not an earlier one', async () => {
    const shop = await rig.newShop();
    const zone = await seedZone(rig, shop, { feeMinor: 0n });
    const variant = await makeVariant(rig, shop, { priceMinor: 10000n });
    const request = { lines: [{ variantId: variant.variantId, quantity: 2 }], zoneId: zone, paymentMethod: 'manual' } as const;
    expect((await rig.priceAndHold(shop, randomUUID(), request)).totalMinor).toBe(20000n);
    await rig.setPrice(shop, variant, 12500n);
    expect((await rig.priceAndHold(shop, randomUUID(), request)).totalMinor).toBe(25000n);
  });

  it('works the example of ORD-2 through the database: 450, 10%, delivery 50, fee 10', async () => {
    const shop = await rig.newShop();
    const zone = await seedZone(rig, shop, { feeMinor: 5000n });
    await rig.setCodFee(shop, true, 1000n);
    await seedCoupon(rig, shop, { code: 'TEN', kind: 'percent', percent: '10' });
    const variant = await makeVariant(rig, shop, { priceMinor: 15000n });
    const quote = await rig.priceAndHold(shop, randomUUID(), { lines: [{ variantId: variant.variantId, quantity: 3 }], zoneId: zone, paymentMethod: 'cod', couponCode: 'ten' });
    expect([quote.subtotalMinor, quote.discountMinor, quote.deliveryMinor, quote.codFeeMinor, quote.totalMinor]).toEqual([45000n, 4500n, 5000n, 1000n, 46500n]);
    expect(quote.currency).toBe('SAR');
  });

  it('prices a three-decimal store in its own minor unit', async () => {
    const shop = await rig.newShop('KWD');
    const zone = await seedZone(rig, shop, { feeMinor: 500n });
    const variant = await makeVariant(rig, shop, { priceMinor: 2250n });
    const quote = await rig.priceAndHold(shop, randomUUID(), { lines: [{ variantId: variant.variantId, quantity: 1 }], zoneId: zone, paymentMethod: 'manual' });
    expect(quote.currency).toBe('KWD');
    expect(formatMoney({ minor: quote.totalMinor, currency: quote.currency })).toBe('2.750');
  });
});
