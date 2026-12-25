// The merchant's checkout use cases (spec 10.1, 7.2): coupons, delivery zones and
// the cash-on-delivery fee. Scopes are checked before anything, every store sees
// only its own, and what the merchant writes is checked before the database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, Scope } from '../../src/kernel/actor.ts';
import { AppError } from '../../src/kernel/errors.ts';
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

async function refusedWith(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'accepted';
}

async function makeCoupon(input: Parameters<HttpKit['checkout']['createCoupon']>[1]): Promise<string> {
  return refusedWith(kit.checkout.createCoupon(shop.actor, input));
}

async function makeZone(input: Parameters<HttpKit['checkout']['createZone']>[1]): Promise<string> {
  return refusedWith(kit.checkout.createZone(shop.actor, input));
}

function staff(of: Merchant, scopes: readonly Scope[]): Actor {
  return { kind: 'staff', id: of.actor.id, storeId: of.storeId, scopes: new Set(scopes) };
}

describe('scopes', () => {
  it('refuse every use case without the scope, and no actor at all', async () => {
    const reader = staff(shop, ['read_settings']);
    const none = staff(shop, ['write_products']);
    const coupon = await kit.checkout.createCoupon(shop.actor, { code: 'SCOPE', kind: 'percent', percent: '10' });
    const reads = (a: Actor | undefined): Promise<unknown>[] => [
      kit.checkout.listCoupons(a, {}),
      kit.checkout.getCoupon(a, coupon.id),
      kit.checkout.listZones(a, {}),
      kit.checkout.getCheckoutSettings(a),
    ];
    const writes = (a: Actor | undefined): Promise<unknown>[] => [
      kit.checkout.createCoupon(a, { code: 'X', kind: 'percent', percent: '1' }),
      kit.checkout.updateCoupon(a, coupon.id, { code: 'X', kind: 'percent', percent: '1' }),
      kit.checkout.deleteCoupon(a, coupon.id),
      kit.checkout.createZone(a, { nameEn: 'A', feeMinor: '0' }),
      kit.checkout.saveCheckoutSettings(a, { codFeeEnabled: true, codFeeMinor: '1' }),
    ];
    for (const result of await Promise.all(reads(reader).map(refusedWith))) expect(result).toBe('accepted');
    for (const result of await Promise.all(writes(reader).map(refusedWith))) expect(result).toBe('actor.scope_missing');
    for (const result of await Promise.all([...reads(none), ...writes(none)].map(refusedWith))) expect(result).toBe('actor.scope_missing');
    for (const result of await Promise.all([...reads(undefined), ...writes(undefined)].map(refusedWith))) expect(result).toBe('actor.missing');
  });

  it('give a write scope the right to read what it writes', async () => {
    const writer = staff(shop, ['write_settings', 'read_settings']);
    expect((await kit.checkout.createCoupon(writer, { code: 'WRITER', kind: 'fixed', amountMinor: '100' })).code).toBe('WRITER');
  });
});

describe('coupons', () => {
  it('creates a percent coupon and a fixed one, and shows them back exactly', async () => {
    const percent = await kit.checkout.createCoupon(shop.actor, { code: 'Spring10', kind: 'percent', percent: '12.5', maxUses: 100, expiresAt: '2030-06-01T00:00:00.000Z' });
    expect(percent).toMatchObject({ code: 'Spring10', kind: 'percent', percent: '12.5000', amountMinor: null, maxUses: 100, usedCount: 0, expiresAt: new Date('2030-06-01T00:00:00.000Z') });
    const fixed = await kit.checkout.createCoupon(shop.actor, { code: 'MINUS5', kind: 'fixed', amountMinor: '500' });
    expect(fixed).toMatchObject({ kind: 'fixed', percent: null, amountMinor: '500', maxUses: null, expiresAt: null });
    expect(await kit.checkout.getCoupon(shop.actor, fixed.id)).toEqual(fixed);
  });

  it('keeps a code unique in the store without regard to case, and lets another store use it', async () => {
    await kit.checkout.createCoupon(shop.actor, { code: 'Unique-1', kind: 'percent', percent: '5' });
    expect(await refusedWith(kit.checkout.createCoupon(shop.actor, { code: 'UNIQUE-1', kind: 'percent', percent: '5' }))).toBe('checkout.coupon_code_taken');
    const other = await kit.newMerchant();
    expect((await kit.checkout.createCoupon(other.actor, { code: 'unique-1', kind: 'percent', percent: '5' })).code).toBe('unique-1');
  });

  it('refuses a coupon that makes no sense', async () => {
    expect(await makeCoupon({ code: '', kind: 'percent', percent: '5' })).toBe('checkout.coupon_code_invalid');
    expect(await makeCoupon({ code: 'a b', kind: 'percent', percent: '5' })).toBe('checkout.coupon_code_invalid');
    expect(await makeCoupon({ code: 'x'.repeat(41), kind: 'percent', percent: '5' })).toBe('checkout.coupon_code_invalid');
    expect(await makeCoupon({ code: 'BADKIND', kind: 'bogo' })).toBe('checkout.coupon_kind_invalid');
    for (const percent of ['0', '0.0000', '100.0001', '101', '-5', '1e2', '5.12345', '', 'ten']) expect(await makeCoupon({ code: 'P', kind: 'percent', percent }), percent).toBe('checkout.coupon_value_invalid');
    expect(await makeCoupon({ code: 'P', kind: 'percent' })).toBe('checkout.coupon_value_invalid');
    expect(await makeCoupon({ code: 'P', kind: 'percent', percent: '5', amountMinor: '100' })).toBe('checkout.coupon_value_invalid');
    for (const amountMinor of ['0', '-1', '1.5', '12345678901234567', 'x']) expect(await makeCoupon({ code: 'F', kind: 'fixed', amountMinor }), amountMinor).toBe('checkout.coupon_value_invalid');
    expect(await makeCoupon({ code: 'F', kind: 'fixed', amountMinor: '100', percent: '5' })).toBe('checkout.coupon_value_invalid');
    for (const maxUses of [0, -1, 1.5]) expect(await makeCoupon({ code: 'M', kind: 'percent', percent: '5', maxUses }), String(maxUses)).toBe('checkout.coupon_max_uses_invalid');
    expect(await makeCoupon({ code: 'E', kind: 'percent', percent: '5', expiresAt: 'tomorrow-ish' })).toBe('checkout.coupon_expiry_invalid');
  });

  it('accepts the edges: 100%, 0.0001%, and 1 as the smallest fixed amount', async () => {
    expect((await kit.checkout.createCoupon(shop.actor, { code: 'EDGE-A', kind: 'percent', percent: '100' })).percent).toBe('100.0000');
    expect((await kit.checkout.createCoupon(shop.actor, { code: 'EDGE-B', kind: 'percent', percent: '0.0001' })).percent).toBe('0.0001');
    expect((await kit.checkout.createCoupon(shop.actor, { code: 'EDGE-C', kind: 'fixed', amountMinor: '1' })).amountMinor).toBe('1');
  });

  it('updates a coupon in place, and refuses to take another coupon\'s code', async () => {
    const made = await kit.checkout.createCoupon(shop.actor, { code: 'CHANGE-ME', kind: 'percent', percent: '5' });
    const changed = await kit.checkout.updateCoupon(shop.actor, made.id, { code: 'CHANGED', kind: 'fixed', amountMinor: '250', maxUses: 3 });
    expect(changed).toMatchObject({ id: made.id, code: 'CHANGED', kind: 'fixed', percent: null, amountMinor: '250', maxUses: 3 });
    await kit.checkout.createCoupon(shop.actor, { code: 'TAKEN-NAME', kind: 'percent', percent: '5' });
    expect(await refusedWith(kit.checkout.updateCoupon(shop.actor, made.id, { code: 'taken-name', kind: 'percent', percent: '5' }))).toBe('checkout.coupon_code_taken');
    expect(await refusedWith(kit.checkout.updateCoupon(shop.actor, '99999999-9999-4999-8999-999999999999', { code: 'Z', kind: 'percent', percent: '5' }))).toBe('checkout.coupon_not_found');
  });

  it('counts the orders that hold a coupon, and keeps a coupon orders used', async () => {
    const made = await kit.checkout.createCoupon(shop.actor, { code: 'USED-ONE', kind: 'percent', percent: '5' });
    await kit.h.td.admin.query('INSERT INTO coupon_redemptions (store_id, order_id, coupon_id, discount_amount, held_at) VALUES ($1, gen_random_uuid(), $2, 0, now())', [shop.storeId, made.id]);
    await kit.h.td.admin.query('INSERT INTO coupon_redemptions (store_id, order_id, coupon_id, discount_amount, held_at, released_at) VALUES ($1, gen_random_uuid(), $2, 0, now(), now())', [shop.storeId, made.id]);
    expect((await kit.checkout.getCoupon(shop.actor, made.id)).usedCount).toBe(1);
    expect(await refusedWith(kit.checkout.deleteCoupon(shop.actor, made.id))).toBe('checkout.coupon_in_use');
    const unused = await kit.checkout.createCoupon(shop.actor, { code: 'UNUSED-ONE', kind: 'percent', percent: '5' });
    await kit.checkout.deleteCoupon(shop.actor, unused.id);
    expect(await refusedWith(kit.checkout.getCoupon(shop.actor, unused.id))).toBe('checkout.coupon_not_found');
    expect(await refusedWith(kit.checkout.deleteCoupon(shop.actor, unused.id))).toBe('checkout.coupon_not_found');
  });

  it('pages by cursor, a hundred at most', async () => {
    const owner = await kit.newMerchant();
    for (let n = 0; n < 5; n += 1) await kit.checkout.createCoupon(owner.actor, { code: `PAGE-${n}`, kind: 'percent', percent: '1' });
    const first = await kit.checkout.listCoupons(owner.actor, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.next).toBe(first.items[1]?.id);
    const second = await kit.checkout.listCoupons(owner.actor, { limit: 2, cursor: first.next });
    const third = await kit.checkout.listCoupons(owner.actor, { limit: 2, cursor: second.next });
    expect([...first.items, ...second.items, ...third.items].map((c) => c.code)).toEqual(['PAGE-0', 'PAGE-1', 'PAGE-2', 'PAGE-3', 'PAGE-4']);
    expect(third.next).toBeUndefined();
    expect(await refusedWith(kit.checkout.listCoupons(owner.actor, { limit: 101 }))).toBe('checkout.limit_invalid');
    expect(await refusedWith(kit.checkout.listCoupons(owner.actor, { limit: 0 }))).toBe('checkout.limit_invalid');
    expect(await refusedWith(kit.checkout.listCoupons(owner.actor, { cursor: 'nope' }))).toBe('checkout.cursor_invalid');
  });

  it('never shows or touches another store\'s coupon, as if it did not exist', async () => {
    const mine = await kit.newMerchant();
    const theirs = await kit.newMerchant();
    const coupon = await kit.checkout.createCoupon(theirs.actor, { code: 'THEIRS-ONLY', kind: 'percent', percent: '50' });
    expect(await refusedWith(kit.checkout.getCoupon(mine.actor, coupon.id))).toBe('checkout.coupon_not_found');
    expect(await refusedWith(kit.checkout.updateCoupon(mine.actor, coupon.id, { code: 'MINE', kind: 'percent', percent: '1' }))).toBe('checkout.coupon_not_found');
    expect(await refusedWith(kit.checkout.deleteCoupon(mine.actor, coupon.id))).toBe('checkout.coupon_not_found');
    expect((await kit.checkout.listCoupons(mine.actor, {})).items).toEqual([]);
    expect((await kit.checkout.getCoupon(theirs.actor, coupon.id)).code).toBe('THEIRS-ONLY');
  });
});

describe('delivery zones', () => {
  it('creates, reads, updates and deletes a zone', async () => {
    const made = await kit.checkout.createZone(shop.actor, { nameAr: 'الرياض', nameEn: 'Riyadh', feeMinor: '2500', freeThresholdMinor: '30000' });
    expect(made).toMatchObject({ nameAr: 'الرياض', nameEn: 'Riyadh', feeMinor: '2500', freeThresholdMinor: '30000', active: true });
    expect(await kit.checkout.getZone(shop.actor, made.id)).toEqual(made);
    const changed = await kit.checkout.updateZone(shop.actor, made.id, { nameEn: 'Riyadh city', feeMinor: '0', freeThresholdMinor: null, active: false });
    expect(changed).toMatchObject({ id: made.id, nameAr: '', nameEn: 'Riyadh city', feeMinor: '0', freeThresholdMinor: null, active: false });
    await kit.checkout.deleteZone(shop.actor, made.id);
    expect(await refusedWith(kit.checkout.getZone(shop.actor, made.id))).toBe('checkout.zone_not_found');
    expect(await refusedWith(kit.checkout.deleteZone(shop.actor, made.id))).toBe('checkout.zone_not_found');
    expect(await refusedWith(kit.checkout.updateZone(shop.actor, made.id, { nameEn: 'x', feeMinor: '0' }))).toBe('checkout.zone_not_found');
  });

  it('archives a deleted zone: the row stays, switched off, and nothing lists or offers it (ORD-27)', async () => {
    const made = await kit.checkout.createZone(shop.actor, { nameEn: 'Gone soon', feeMinor: '900' });
    await kit.checkout.deleteZone(shop.actor, made.id);
    const row = await kit.h.td.admin.query<{ active: boolean; archived: boolean }>('SELECT active, archived_at IS NOT NULL AS archived FROM delivery_zones WHERE id = $1', [made.id]);
    expect(row.rows).toEqual([{ active: false, archived: true }]);
    expect((await kit.checkout.listZones(shop.actor, { limit: 100 })).items.map((z) => z.id)).not.toContain(made.id);
  });

  it('refuses a zone without a name, with a name too long or with a bad amount', async () => {
    expect(await makeZone({ feeMinor: '0' })).toBe('checkout.zone_name_required');
    expect(await makeZone({ nameAr: '  ', nameEn: ' ', feeMinor: '0' })).toBe('checkout.zone_name_required');
    expect(await makeZone({ nameEn: 'x'.repeat(101), feeMinor: '0' })).toBe('checkout.zone_name_too_long');
    for (const fee of ['-1', '1.5', '', 'free', '9'.repeat(16)]) expect(await makeZone({ nameEn: 'A', feeMinor: fee }), fee).toBe('checkout.amount_invalid');
    expect(await makeZone({ nameEn: 'A', feeMinor: '0', freeThresholdMinor: '-5' })).toBe('checkout.amount_invalid');
  });

  it('isolates zones between stores and pages them', async () => {
    const mine = await kit.newMerchant();
    const theirs = await kit.newMerchant();
    const zone = await kit.checkout.createZone(theirs.actor, { nameEn: 'Theirs', feeMinor: '1' });
    expect(await refusedWith(kit.checkout.getZone(mine.actor, zone.id))).toBe('checkout.zone_not_found');
    expect(await refusedWith(kit.checkout.updateZone(mine.actor, zone.id, { nameEn: 'Mine now', feeMinor: '1' }))).toBe('checkout.zone_not_found');
    expect(await refusedWith(kit.checkout.deleteZone(mine.actor, zone.id))).toBe('checkout.zone_not_found');
    for (const name of ['A', 'B', 'C']) await kit.checkout.createZone(mine.actor, { nameEn: name, feeMinor: '1' });
    const first = await kit.checkout.listZones(mine.actor, { limit: 2 });
    const rest = await kit.checkout.listZones(mine.actor, { limit: 2, cursor: first.next });
    expect([...first.items, ...rest.items].map((z) => z.nameEn)).toEqual(['A', 'B', 'C']);
    expect(rest.next).toBeUndefined();
  });
});

describe('the cash-on-delivery fee', () => {
  it('is off, at nothing, until the merchant sets it, and the settings tell how many zones can take orders', async () => {
    const fresh = await kit.newMerchant();
    expect(await kit.checkout.getCheckoutSettings(fresh.actor)).toEqual({ codFeeEnabled: false, codFeeMinor: '0', activeZones: 0 });
    await kit.checkout.createZone(fresh.actor, { nameEn: 'On', feeMinor: '0' });
    await kit.checkout.createZone(fresh.actor, { nameEn: 'Off', feeMinor: '0', active: false });
    expect(await kit.checkout.saveCheckoutSettings(fresh.actor, { codFeeEnabled: true, codFeeMinor: '1500' })).toEqual({ codFeeEnabled: true, codFeeMinor: '1500', activeZones: 1 });
    expect(await kit.checkout.saveCheckoutSettings(fresh.actor, { codFeeEnabled: false, codFeeMinor: '1500' })).toMatchObject({ codFeeEnabled: false, codFeeMinor: '1500' });
    expect(await kit.checkout.getCheckoutSettings(fresh.actor)).toMatchObject({ codFeeEnabled: false, codFeeMinor: '1500' });
  });

  it('refuses a fee that is not an amount, and is separate per store', async () => {
    const a = await kit.newMerchant();
    const b = await kit.newMerchant();
    expect(await refusedWith(kit.checkout.saveCheckoutSettings(a.actor, { codFeeEnabled: true, codFeeMinor: '-1' }))).toBe('checkout.amount_invalid');
    await kit.checkout.saveCheckoutSettings(a.actor, { codFeeEnabled: true, codFeeMinor: '700' });
    expect(await kit.checkout.getCheckoutSettings(b.actor)).toMatchObject({ codFeeEnabled: false, codFeeMinor: '0' });
  });
});
