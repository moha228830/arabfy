// SHP-2: every zone gives the delivery fee it always gave. The old arithmetic is written out here (the zone's fee, free once the
// subtotal after the discount reaches its threshold) and compared with what the real hold now answers, over many carts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedZone } from '../checkout/kit.ts';
import { createShippingRig, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

/** The arithmetic of before the rates: the zone's own fee and threshold. */
function oldFee(feeMinor: bigint, thresholdMinor: bigint | null, subtotalAfterDiscount: bigint): bigint {
  return thresholdMinor !== null && subtotalAfterDiscount >= thresholdMinor ? 0n : feeMinor;
}

describe('SHP-2: the zones of before', () => {
  it('give the same fee as the old arithmetic on hundreds of carts (zone fee, free threshold, any quantity and price)', async () => {
    const zones = [
      { feeMinor: 0n, thresholdMinor: null },
      { feeMinor: 700n, thresholdMinor: null },
      { feeMinor: 1500n, thresholdMinor: 10_000n },
      { feeMinor: 2500n, thresholdMinor: 1n },
      { feeMinor: 999n, thresholdMinor: 0n },
    ];
    const prices = [1n, 333n, 4500n, 9999n, 10_000n];
    const quantities = [1, 2, 3, 7];
    let checked = 0;
    for (const z of zones) {
      const zoneId = await seedZone(t.rig, t.shop, { feeMinor: z.feeMinor, ...(z.thresholdMinor === null ? {} : { freeThresholdMinor: z.thresholdMinor }) });
      for (const price of prices) {
        const made = await t.variant({ priceMinor: price });
        for (const quantity of quantities) {
          const quote = await t.rig.priceAndHold(t.shop, crypto.randomUUID(), { lines: [{ variantId: made.variantId, quantity }], zoneId, paymentMethod: 'manual' });
          const subtotal = price * BigInt(quantity);
          expect(quote.deliveryMinor, `${z.feeMinor.toString()}/${String(z.thresholdMinor)} x ${price.toString()} x ${String(quantity)}`).toBe(oldFee(z.feeMinor, z.thresholdMinor, subtotal));
          expect(quote.delivery).toMatchObject({ mode: 'delivery', methodId: null, rateKind: 'fixed' });
          checked += 1;
        }
      }
    }
    expect(checked).toBe(zones.length * prices.length * quantities.length);
  }, 120_000);
});
