// SHP-3: the zone is found from the shopper's address by the narrowest area that matches (a city beats a region beats a country),
// the fee is worked out on the server for the method asked, and the order keeps the method's name, its rate kind and its fee after
// the merchant changes or removes them. A weight or value method that does not serve the cart is refused.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedZone } from '../checkout/kit.ts';
import { createShippingRig, type ShippingRig } from './kit.ts';

let t: ShippingRig;
let riyadh: string;
let jeddah: string;
beforeAll(async () => {
  t = await createShippingRig();
  riyadh = await seedZone(t.rig, t.shop, { feeMinor: 500n, nameEn: 'Saudi' });
  jeddah = await seedZone(t.rig, t.shop, { feeMinor: 900n, nameEn: 'Jeddah' });
  const setup = t.rig.service.shipping;
  await setup.addArea(t.shop.owner, riyadh, { country: 'SA' });
  await setup.addArea(t.shop.owner, jeddah, { country: 'SA', region: 'Makkah', city: 'Jeddah' });
});
afterAll(async () => {
  await t.close();
});

const priced = async (request: Record<string, unknown>, quantity = 1, weightGrams?: number) => {
  const made = await t.variant({ priceMinor: 2000n, ...(weightGrams === undefined ? {} : { weightGrams }) });
  return t.rig.priceAndHold(t.shop, randomUUID(), { lines: [{ variantId: made.variantId, quantity }], zoneId: '', paymentMethod: 'manual', ...request });
};

describe('SHP-3: the zone from the address', () => {
  it('takes the narrowest area that matches', async () => {
    expect(await priced({ address: { country: 'SA', region: 'Makkah', city: 'Jeddah' } })).toMatchObject({ zoneId: jeddah, deliveryMinor: 900n });
    expect(await priced({ address: { country: 'sa', city: 'جدة' } })).toMatchObject({ zoneId: riyadh });
    expect(await priced({ address: { country: 'SA', city: 'Dammam' } })).toMatchObject({ zoneId: riyadh, deliveryMinor: 500n });
  });

  it('matches the city however it is written (case, spaces, alef and taa marbuta forms)', async () => {
    const zone = await seedZone(t.rig, t.shop, { feeMinor: 1100n, nameEn: 'Abha' });
    await t.rig.service.shipping.addArea(t.shop.owner, zone, { country: 'EG', city: 'الإسكندرية' });
    expect(await priced({ address: { country: 'eg', city: '  الاسكندريه ' } })).toMatchObject({ zoneId: zone });
  });

  it('refuses an address no area holds, and a named zone wins over the address', async () => {
    await expect(priced({ address: { country: 'FR', city: 'Paris' } })).rejects.toMatchObject({ code: 'checkout.zone_unknown' });
    await expect(priced({})).rejects.toMatchObject({ code: 'checkout.zone_unknown' });
    expect(await priced({ zoneId: jeddah, address: { country: 'SA', city: 'Dammam' } })).toMatchObject({ zoneId: jeddah });
  });

  it('keeps an area of one store out of the other store', async () => {
    const other = await t.rig.newShop();
    await seedZone(t.rig, other, { feeMinor: 100n });
        await expect(t.rig.service.shipping.listAreas(other.owner, jeddah)).rejects.toMatchObject({ code: 'checkout.zone_not_found' });
  });
});

describe('SHP-3: the method and its rate', () => {
  it('prices a weight method by the cart weight and keeps the method on the order after it changes', async () => {
    const setup = t.rig.service.shipping;
    const method = await setup.createMethod(t.shop.owner, riyadh, {
      nameAr: 'شحن بالوزن',
      nameEn: 'By weight',
      kind: 'weight',
      bands: [{ upTo: '1000', feeMinor: '800' }, { upTo: '5000', feeMinor: '1600' }],
    });
    const light = await t.variant({ priceMinor: 2000n, weightGrams: 400 });
    const ask = (quantity: number) => ({ lines: [{ variantId: light.variantId, quantity }], zoneId: riyadh, methodId: method.id, paymentMethod: 'manual' as const });
    expect((await t.rig.priceAndHold(t.shop, randomUUID(), ask(2))).deliveryMinor).toBe(800n);
    expect((await t.rig.priceAndHold(t.shop, randomUUID(), ask(3))).deliveryMinor).toBe(1600n);
    const heavy = await t.variant({ priceMinor: 2000n, weightGrams: 3000 });
    await expect(t.rig.priceAndHold(t.shop, randomUUID(), { ...ask(1), lines: [{ variantId: heavy.variantId, quantity: 2 }] })).rejects.toMatchObject({ code: 'checkout.delivery_method_unknown' });

    const placed = await t.place({ lines: [{ variantId: light.variantId, quantity: 3 }], zoneId: riyadh, request: { methodId: method.id } });
    const before = await t.orders.getOrder(t.staff, placed.orderId);
    expect(before.delivery).toMatchObject({ mode: 'delivery', method: { ar: 'شحن بالوزن', en: 'By weight' }, rateKind: 'weight' });
    expect(before.deliveryMinor).toBe('1600');

    await setup.updateMethod(t.shop.owner, riyadh, method.id, { nameEn: 'Renamed', kind: 'fixed', feeMinor: '1' });
    await setup.deleteMethod(t.shop.owner, method.id);
    expect((await t.orders.getOrder(t.staff, placed.orderId)).delivery).toEqual(before.delivery);
    await expect(t.sql('UPDATE orders SET delivery_rate_kind = $2 WHERE id = $1', [placed.orderId, 'value'])).rejects.toMatchObject({ code: '23514' });
    expect((await t.sql('SELECT delivery_method_name_en AS n, delivery_rate_kind AS k FROM orders WHERE id = $1', [placed.orderId]))[0]).toEqual({ n: 'By weight', k: 'weight' });
  });

  it('prices a value method by the cart value before the discount, and refuses a method the merchant did not offer', async () => {
    const method = await t.rig.service.shipping.createMethod(t.shop.owner, riyadh, {
      nameEn: 'By value',
      kind: 'value',
      freeThresholdMinor: '9000',
      bands: [{ upTo: '3000', feeMinor: '700' }, { upTo: null, feeMinor: '300' }],
    });
    const item = await t.variant({ priceMinor: 2000n });
    const ask = (quantity: number, methodId = method.id) => t.rig.priceAndHold(t.shop, randomUUID(), { lines: [{ variantId: item.variantId, quantity }], zoneId: riyadh, methodId, paymentMethod: 'manual' });
    expect((await ask(1)).deliveryMinor).toBe(700n);
    expect((await ask(2)).deliveryMinor).toBe(300n);
    expect((await ask(5)).deliveryMinor).toBe(0n);
    await expect(ask(1, randomUUID())).rejects.toMatchObject({ code: 'checkout.delivery_method_unknown' });
  });

  it('refuses bands that are wrong and a method for a zone that is not the store\'s', async () => {
    const setup = t.rig.service.shipping;
    await expect(setup.createMethod(t.shop.owner, riyadh, { nameEn: 'x', kind: 'weight', bands: [{ upTo: '10', feeMinor: '1' }, { upTo: '10', feeMinor: '2' }] })).rejects.toMatchObject({ code: 'checkout.bands_not_rising' });
    await expect(setup.createMethod(t.shop.owner, riyadh, { nameEn: 'x', kind: 'fixed' })).rejects.toMatchObject({ code: 'checkout.method_fee_required' });
    await expect(setup.createMethod(t.shop.owner, randomUUID(), { nameEn: 'x', kind: 'fixed', feeMinor: '1' })).rejects.toMatchObject({ code: 'checkout.zone_not_found' });
  });
});
