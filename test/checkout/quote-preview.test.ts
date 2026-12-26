// ORD-32: the figures the checkout page shows come from ONE function, `previewQuote`, that needs no
// session. It is tried here with answers written by hand, and then through the real page and the real
// submit, which must agree on the total.
import { describe, expect, it } from 'vitest';
import { defaultTerms } from '../../src/modules/orders/index.ts';
import { previewQuote, type PreviewReads } from '../../src/modules/checkout/application/quote-preview.ts';
import type { CouponRecord, VariantFacts, ZoneRecord } from '../../src/modules/checkout/application/ports.ts';
import { seedCoupon } from './kit.ts';
import { CHECKOUT_HOST, formFor, keyOf, seenTotalOf, startPages } from '../checkout-pages/kit.ts';

const NOW = new Date('2030-01-01T00:00:00.000Z');
const SHIRT = '11111111-1111-4111-8111-111111111111';
const HAT = '22222222-2222-4222-8222-222222222222';
const RIYADH = '33333333-3333-4333-8333-333333333333';
const JEDDAH = '44444444-4444-4444-8444-444444444444';

function variant(id: string, over: Partial<VariantFacts> = {}): VariantFacts {
  return { variantId: id, productId: `p-${id}`, productHandle: 'p', published: true, titleAr: 'قميص', titleEn: 'Shirt', variantTitleAr: '', variantTitleEn: '', sku: null, priceMinor: 4500n, available: null, imageSrc: null, preorder: false, preorderExpectedOn: null, rule: { soldByWeight: false, step: 1, min: 1, max: null }, unitAr: '', unitEn: '', weightGrams: null, ...over };
}

function zone(id: string, nameEn: string, feeMinor: bigint): ZoneRecord {
  return { id, nameAr: nameEn, nameEn, feeMinor, freeThresholdMinor: null, active: true, archived: false, createdAt: NOW, updatedAt: NOW };
}

interface Setup {
  readonly variants?: readonly VariantFacts[];
  readonly zones?: readonly ZoneRecord[];
  readonly instructions?: string;
  readonly codFee?: bigint;
  readonly coupons?: readonly CouponRecord[];
}

function reads(setup: Setup = {}): PreviewReads {
  const variants = setup.variants ?? [variant(SHIRT), variant(HAT, { priceMinor: 1000n })];
  return {
    shopFacts: () => Promise.resolve({ nameAr: 'متجر', nameEn: 'Shop', currency: 'SAR', manualInstructionsAr: setup.instructions ?? '', manualInstructionsEn: '', whatsappNumber: '' }),
    variants: (ids) => Promise.resolve(variants.filter((v) => ids.includes(v.variantId))),
    addonGroups: () => Promise.resolve([]),
    lineQuantityCap: () => Promise.resolve(10),
    activeZones: () => Promise.resolve(setup.zones ?? [zone(RIYADH, 'Riyadh', 1000n), zone(JEDDAH, 'Jeddah', 2500n)]),
    paymentSetup: () => Promise.resolve({ hasInstructions: (setup.instructions ?? '').trim() !== '', hasGateway: false, terms: setup.codFee === undefined ? [] : [{ ...defaultTerms('cod'), feeMinor: setup.codFee }] }),
    discountsFor: (code) => Promise.resolve((setup.coupons ?? []).filter((c) => c.automatic || (code !== undefined && c.code?.toLowerCase() === code.toLowerCase()))),
    customerStanding: () => Promise.resolve({ ordersCount: 0, spentMinor: 0n, lastOrderAt: null, tags: [], cities: [] }),
    segmentRules: () => Promise.resolve(new Map()),
    customerUses: () => Promise.resolve(new Map()),
    collectionsOf: () => Promise.resolve(new Map()),
    zoneAreas: () => Promise.resolve([]),
    methodsOfZone: () => Promise.resolve([]),
    pickupLocation: () => Promise.resolve(undefined),
    pickupLocations: () => Promise.resolve([]),
    slot: () => Promise.resolve(undefined),
    openSlots: () => Promise.resolve([]),
  };
}

const LINES = [
  { variantId: SHIRT, quantity: 2 },
  { variantId: HAT, quantity: 1 },
];

describe('ORD-32: previewQuote with no session', () => {
  it('prices the lines, picks the first zone and the cash method, and adds the zone fee', async () => {
    const preview = await previewQuote(reads(), LINES, {}, NOW);
    expect(preview.lines.map((l) => [l.variantId, l.lineTotalMinor])).toEqual([[SHIRT, '9000'], [HAT, '1000']]);
    expect(preview.zone?.id).toBe(RIYADH);
    expect(preview.method).toBe('cod');
    expect(preview.totals).toEqual({ subtotalMinor: '10000', discountMinor: '0', deliveryMinor: '1000', codFeeMinor: '0', totalMinor: '11000' });
    expect(preview.couponError).toBeUndefined();
  });

  it('follows the selection: another zone, and the cash-on-delivery fee only for the method that carries it', async () => {
    const picked = await previewQuote(reads({ codFee: 300n }), LINES, { zoneId: JEDDAH.toUpperCase() }, NOW);
    expect([picked.zone?.id, picked.totals?.deliveryMinor, picked.totals?.codFeeMinor, picked.totals?.totalMinor]).toEqual([JEDDAH, '2500', '300', '12800']);
  });

  it('offers the manual method only with instructions, and falls back to cash when it is picked without them', async () => {
    const without = await previewQuote(reads({ codFee: 300n }), LINES, { method: 'manual' }, NOW);
    expect([without.methods, without.method]).toEqual([['cod'], 'cod']);
    const withText = await previewQuote(reads({ codFee: 300n, instructions: 'Transfer to IBAN' }), LINES, { method: 'manual' }, NOW);
    expect([withText.methods, withText.method, withText.totals?.codFeeMinor]).toEqual([['cod', 'manual'], 'manual', '0']);
  });

  it('drops a line that is unavailable or sold out, and says so', async () => {
    const preview = await previewQuote(reads({ variants: [variant(SHIRT, { published: false }), variant(HAT, { available: 0 })] }), LINES, {}, NOW);
    expect(preview.lines).toEqual([]);
    expect(preview.notices.map((n) => n.code)).toEqual(['checkout.cart_line_removed_unavailable', 'checkout.cart_line_removed_sold_out']);
    expect(preview.totals).toBeUndefined();
  });

  it('has no totals when there is nowhere to deliver', async () => {
    expect((await previewQuote(reads({ zones: [] }), LINES, {}, NOW)).totals).toBeUndefined();
  });

  it('applies a coupon, and when it is refused says why and prices without it', async () => {
    const coupon: CouponRecord = {
      id: 'c1', code: 'TEN', title: '', kind: 'percent', percent: '10.0000', amountMinor: null, buyQuantity: null, getQuantity: null, getPercent: null, scope: 'order', scopeIds: [], combinable: false,
      automatic: false, active: true, maxUses: null, usedCount: 0, startsAt: null, expiresAt: null, minSubtotalMinor: null, minQuantity: null, firstOrderOnly: false, segmentId: null, perCustomerLimit: null,
      createdAt: NOW, updatedAt: NOW,
    };
    const applied = await previewQuote(reads({ coupons: [coupon] }), LINES, { coupon: 'ten' }, NOW);
    expect([applied.totals?.discountMinor, applied.totals?.totalMinor]).toEqual(['1000', '10000']);
    const refused = await previewQuote(reads({ coupons: [{ ...coupon, expiresAt: new Date(NOW.getTime() - 1) }] }), LINES, { coupon: 'ten' }, NOW);
    expect(refused.couponError).toEqual({ kind: 'conflict', code: 'checkout.coupon_expired' });
    expect(refused.totals?.discountMinor).toBe('0');
  });
});

describe('ORD-32: the page and the submit get the same total', () => {
  it('shows, and then charges, the same figure for a zone, a method and a coupon', async () => {
    const kit = await startPages();
    try {
      const shop = await kit.shop({ manual: 'حوّل إلى الحساب' });
      await seedCoupon(kit.rig, shop, { code: 'SAVE10', kind: 'percent', percent: '10' });
      const path = await kit.checkout(shop, await kit.cart(shop, 3));
      const query = `?zone_id=${shop.zoneId}&payment_method=manual&coupon=SAVE10`;
      const page = (await kit.get(CHECKOUT_HOST, `${path}${query}`)).body;
      const shown = seenTotalOf(page);
      const reply = await kit.post(CHECKOUT_HOST, path, formFor(shop, keyOf(page), { payment_method: 'manual', coupon: 'SAVE10', seen_total: shown }));
      expect(reply.statusCode).toBe(303);
      const stored = await kit.rig.catalog.stores.td.admin.query<{ total_minor: string }>('SELECT total_minor::text FROM orders WHERE store_id = $1', [shop.storeId]);
      // 3 x 45.00 = 135.00, less 10% = 121.50, plus the zone's 10.00; no cash-on-delivery fee on the manual method.
      expect(stored.rows).toEqual([{ total_minor: shown }]);
      expect(shown).toBe('13150');
    } finally {
      await kit.close();
    }
  });
});
