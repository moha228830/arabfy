// PAY-1: a store's payment methods (spec 18.3). The shopper is offered only the methods that are on, that the
// registry shows, and whose limits admit the order's total before the method's own fee; the fee of the chosen
// method is added; a method that is not offered is refused. The cash-on-delivery fee and its switch moved into
// the table from checkout_settings, and the move loses nothing.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import type { PaymentMethod } from '../../src/modules/checkout/index.ts';
import { CHECKOUT_HOST, formFor, keyOf, seenTotalOf, startPages, type Pages, type Shop } from '../checkout-pages/kit.ts';

let kit: Pages;
beforeAll(async () => {
  kit = await startPages();
});
afterAll(async () => {
  await kit.close();
});

const admin = (): Pages['rig']['catalog']['stores']['td']['admin'] => kit.rig.catalog.stores.td.admin;

interface Terms {
  readonly enabled?: boolean;
  readonly min?: bigint | null;
  readonly max?: bigint | null;
  readonly fee?: bigint;
}

/** Saves one method's terms through the merchant's use case, the way the panel does. */
async function setMethod(shop: Shop, method: PaymentMethod, terms: Terms): Promise<void> {
  await kit.rig.service.savePaymentMethods(shop.owner, {
    methods: [{ method, enabled: terms.enabled ?? true, minTotalMinor: terms.min?.toString() ?? null, maxTotalMinor: terms.max?.toString() ?? null, feeMinor: (terms.fee ?? 0n).toString() }],
  });
}

// The product costs 45.00 and the zone's delivery is 10.00: one unit is 55.00 before any method fee, two are 100.00.
async function open(shop: Shop, quantity: number): Promise<{ readonly path: string; readonly token: string; readonly key: string }> {
  const path = await kit.checkout(shop, await kit.cart(shop, quantity));
  return { path, token: path.split('/').pop() ?? '', key: keyOf((await kit.get(CHECKOUT_HOST, path)).body) };
}

async function offered(shop: Shop, quantity: number): Promise<readonly string[]> {
  return (await kit.pages.open((await open(shop, quantity)).token)).methods;
}

describe('PAY-1: which methods a shopper is offered', () => {
  it('offers cash on delivery to a store that never set anything, and the transfer once it has instructions', async () => {
    expect(await offered(await kit.shop(), 1)).toEqual(['cod']);
    expect(await offered(await kit.shop({ manual: 'حوّل المبلغ' }), 1)).toEqual(['cod', 'manual']);
  });

  it('leaves out a method that is switched off', async () => {
    const shop = await kit.shop({ manual: 'حوّل المبلغ' });
    await setMethod(shop, 'cod', { enabled: false });
    expect(await offered(shop, 1)).toEqual(['manual']);
    await setMethod(shop, 'cod', { enabled: true });
    await setMethod(shop, 'manual', { enabled: false });
    expect(await offered(shop, 1)).toEqual(['cod']);
  });

  it('keeps a method whose limits admit the total and drops it outside them, the limits themselves being inside', async () => {
    const shop = await kit.shop({ manual: 'حوّل المبلغ' });
    await setMethod(shop, 'cod', { max: 5500n });
    await setMethod(shop, 'manual', { min: 10000n });
    expect(await offered(shop, 1)).toEqual(['cod']);
    expect(await offered(shop, 2)).toEqual(['manual']);
    await setMethod(shop, 'cod', { max: 5499n });
    expect(await offered(shop, 1)).toEqual([]);
  });

  it('reads the limits on the total before the method fee, so a fee never pushes a method out of its own range', async () => {
    const shop = await kit.shop();
    await setMethod(shop, 'cod', { max: 10000n, fee: 500n });
    expect(await offered(shop, 2)).toEqual(['cod']);
  });

  it('never offers the card before a gateway is installed, however the row is set', async () => {
    const shop = await kit.shop({ manual: 'حوّل المبلغ' });
    await admin().query("INSERT INTO store_payment_methods (store_id, method, enabled, version) VALUES ($1, 'card', true, 1) ON CONFLICT (store_id, method) DO UPDATE SET enabled = true", [shop.storeId]);
    expect(await offered(shop, 1)).toEqual(['cod', 'manual']);
  });
});

describe('PAY-1: the fee of the chosen method', () => {
  it('is added to the total the shopper sees and to the order, from the cod row', async () => {
    const shop = await kit.shop({ manual: 'حوّل المبلغ' });
    await setMethod(shop, 'cod', { fee: 700n });
    const { path, key } = await open(shop, 2);
    const cod = await kit.post(CHECKOUT_HOST, path, { ...formFor(shop, key), intent: 'preview' });
    expect(seenTotalOf(cod.body)).toBe('10700');
    const manual = await kit.post(CHECKOUT_HOST, path, { ...formFor(shop, key, { payment_method: 'manual' }), intent: 'preview' });
    expect(seenTotalOf(manual.body)).toBe('10000');
    const placed = await kit.post(CHECKOUT_HOST, path, { ...formFor(shop, key), seen_total: '10700' });
    expect(placed.statusCode).toBe(303);
    const row = await admin().query<{ cod_fee_minor: string; total_minor: string }>('SELECT cod_fee_minor::text, total_minor::text FROM orders WHERE store_id = $1', [shop.storeId]);
    expect(row.rows).toEqual([{ cod_fee_minor: '700', total_minor: '10700' }]);
  });

  it('is only ever the cash-on-delivery fee: the database refuses a fee on another method', async () => {
    const shop = await kit.shop();
    for (const method of ['manual', 'card']) {
      await expect(admin().query('INSERT INTO store_payment_methods (store_id, method, enabled, fee_minor, version) VALUES ($1, $2, false, 100, 1)', [shop.storeId, method])).rejects.toMatchObject({ code: '23514' });
    }
    await expect(kit.rig.service.savePaymentMethods(shop.owner, { methods: [{ method: 'manual', enabled: true, minTotalMinor: null, maxTotalMinor: null, feeMinor: '100' }] })).rejects.toMatchObject({ code: 'checkout.method_fee_invalid' });
  });

  it('is still written by the older route, which the cod row follows', async () => {
    const shop = await kit.shop();
    await kit.rig.setCodFee(shop, true, 900n);
    expect((await kit.rig.service.listPaymentMethods(shop.owner)).methods.find((m) => m.method === 'cod')).toMatchObject({ feeMinor: '900', enabled: true });
    await kit.rig.setCodFee(shop, false, 900n);
    expect((await kit.rig.service.listPaymentMethods(shop.owner)).methods.find((m) => m.method === 'cod')).toMatchObject({ feeMinor: '0' });
  });
});

describe('PAY-1: a method that is not offered is refused', () => {
  it('refuses the order of a shopper who posts a method that is off, or outside its limits, and makes no order', async () => {
    const shop = await kit.shop({ manual: 'حوّل المبلغ' });
    await setMethod(shop, 'cod', { enabled: false });
    const { path, key } = await open(shop, 1);
    const off = await kit.post(CHECKOUT_HOST, path, formFor(shop, key));
    expect(off.statusCode).toBe(400);
    await setMethod(shop, 'cod', { max: 100n });
    const outside = await kit.post(CHECKOUT_HOST, path, formFor(shop, key));
    expect(outside.statusCode).toBe(400);
    expect(await kit.orderCount(shop)).toBe(0);
    await setMethod(shop, 'cod', { max: 5500n });
    expect((await kit.post(CHECKOUT_HOST, path, formFor(shop, key))).statusCode).toBe(303);
  });

  it('refuses in the order transaction itself when the order is the shopper\'s, and not the merchant\'s own entry', async () => {
    const shop = await kit.shop();
    await setMethod(shop, 'cod', { enabled: false });
    const request = { lines: [{ variantId: shop.variant.variantId, quantity: 1 }], zoneId: shop.zoneId, paymentMethod: 'cod' } as const;
    await expect(kit.rig.priceAndHold(shop, randomUUID(), { ...request, shopper: true })).rejects.toMatchObject({ code: 'checkout.method_not_offered' });
    await expect(kit.rig.priceAndHold(shop, randomUUID(), { ...request, shopper: true })).rejects.toBeInstanceOf(AppError);
    expect((await kit.rig.priceAndHold(shop, randomUUID(), request)).totalMinor).toBe(5500n);
  });

  it('holds a card order to the store\'s own switch and limits too, once its payment has started', async () => {
    const shop = await kit.shop();
    const request = { lines: [{ variantId: shop.variant.variantId, quantity: 1 }], zoneId: shop.zoneId, paymentMethod: 'card', shopper: true } as const;
    await expect(kit.rig.priceAndHold(shop, randomUUID(), request)).rejects.toMatchObject({ code: 'checkout.method_not_offered' });
    const cardRow = (max: string | null): Promise<unknown> =>
      admin().query("INSERT INTO store_payment_methods (store_id, method, enabled, max_total_minor, version) VALUES ($1, 'card', true, $2, 1) ON CONFLICT (store_id, method) DO UPDATE SET enabled = true, max_total_minor = $2", [shop.storeId, max]);
    await cardRow('5000');
    await expect(kit.rig.priceAndHold(shop, randomUUID(), request)).rejects.toMatchObject({ code: 'checkout.method_not_offered' });
    await cardRow(null);
    expect((await kit.rig.priceAndHold(shop, randomUUID(), request)).totalMinor).toBe(5500n);
  });

  it('does not let the card be switched on while no gateway is installed', async () => {
    const shop = await kit.shop();
    await expect(kit.rig.service.savePaymentMethods(shop.owner, { methods: [{ method: 'card', enabled: true, minTotalMinor: null, maxTotalMinor: null, feeMinor: '0' }] })).rejects.toMatchObject({ code: 'checkout.method_needs_gateway' });
    expect((await kit.rig.service.listPaymentMethods(shop.owner)).methods.find((m) => m.method === 'card')).toMatchObject({ enabled: false, needsGateway: true });
  });

  it('refuses limits that are not an amount, or whose minimum is above the maximum', async () => {
    const shop = await kit.shop();
    const save = (min: string | null, max: string | null): Promise<unknown> => kit.rig.service.savePaymentMethods(shop.owner, { methods: [{ method: 'cod', enabled: true, minTotalMinor: min, maxTotalMinor: max, feeMinor: '0' }] });
    await expect(save('x', null)).rejects.toMatchObject({ code: 'checkout.amount_invalid' });
    await expect(save('900', '800')).rejects.toMatchObject({ code: 'checkout.method_limits_invalid' });
    await expect(save('800', '800')).resolves.toBeDefined();
  });
});

describe('PAY-1: the move out of the older settings', () => {
  it('writes every existing store a cod row with its fee and the switch as they were, a manual row on, a card row off', async () => {
    const withFee = await kit.shop();
    const withFeeOff = await kit.shop();
    const untouched = await kit.shop();
    await admin().query('INSERT INTO checkout_settings (store_id, cod_fee_enabled, cod_fee_amount) VALUES ($1, true, 700), ($2, false, 300)', [withFee.storeId, withFeeOff.storeId]);
    await admin().query('DELETE FROM store_payment_methods WHERE store_id = ANY($1::uuid[])', [[withFee.storeId, withFeeOff.storeId, untouched.storeId]]);
    const text = await readFile(fileURLToPath(new URL('../../db/migrations/0062_store_payment_methods_backfill.sql', import.meta.url)), 'utf8');
    await kit.rig.catalog.stores.td.asMigrator(text);
    await kit.rig.catalog.stores.td.asMigrator(text);
    const rows = async (shop: Shop): Promise<unknown> =>
      (await admin().query('SELECT method, enabled, fee_minor::text AS fee, min_total_minor, max_total_minor FROM store_payment_methods WHERE store_id = $1 ORDER BY method', [shop.storeId])).rows;
    const none = { min_total_minor: null, max_total_minor: null };
    expect(await rows(withFee)).toEqual([{ method: 'card', enabled: false, fee: '0', ...none }, { method: 'cod', enabled: true, fee: '700', ...none }, { method: 'manual', enabled: true, fee: '0', ...none }]);
    // The switch was off: no fee was charged, and none is now.
    expect(await rows(withFeeOff)).toEqual([{ method: 'card', enabled: false, fee: '0', ...none }, { method: 'cod', enabled: true, fee: '0', ...none }, { method: 'manual', enabled: true, fee: '0', ...none }]);
    expect(await rows(untouched)).toHaveLength(3);
    // The older columns are left as they were.
    expect((await admin().query('SELECT cod_fee_enabled, cod_fee_amount::text AS a FROM checkout_settings WHERE store_id = $1', [withFeeOff.storeId])).rows).toEqual([{ cod_fee_enabled: false, a: '300' }]);
  });

  it('does not overwrite what a merchant has set since', async () => {
    const shop = await kit.shop();
    await setMethod(shop, 'cod', { fee: 123n });
    const text = await readFile(fileURLToPath(new URL('../../db/migrations/0062_store_payment_methods_backfill.sql', import.meta.url)), 'utf8');
    await kit.rig.catalog.stores.td.asMigrator(text);
    expect((await kit.rig.service.listPaymentMethods(shop.owner)).methods.find((m) => m.method === 'cod')).toMatchObject({ feeMinor: '123' });
  });
});
