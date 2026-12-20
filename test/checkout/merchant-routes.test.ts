// The merchant's checkout routes under /v1 (spec 10.1, 15.1), asked over HTTP with
// real sessions: the shape of each answer, the scopes, and another store's ids.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createHttpKit, type HttpKit, type Merchant } from './http-kit.ts';

let kit: HttpKit;
let shop: Merchant;
let other: Merchant;

beforeAll(async () => {
  kit = await createHttpKit();
  shop = await kit.newMerchant();
  other = await kit.newMerchant();
});

afterAll(async () => {
  await kit.close();
});

const Coupon = z.object({ id: z.string(), code: z.string(), kind: z.string(), percent: z.string().nullable(), amountMinor: z.string().nullable(), usedCount: z.number() });
const Zone = z.object({ id: z.string(), nameEn: z.string(), feeMinor: z.string(), freeThresholdMinor: z.string().nullable(), active: z.boolean() });
const base = (m: Merchant): string => `/v1/stores/${m.storeId}`;
const token = (m: Merchant): string => m.owner.sessionToken;

describe('coupons', () => {
  it('creates (201), lists, reads, updates and deletes (204)', async () => {
    const created = await kit.panel(token(shop), 'POST', `${base(shop)}/coupons`, { code: 'HTTP10', kind: 'percent', percent: '10', maxUses: 5 });
    expect(created.status).toBe(201);
    const coupon = Coupon.parse(created.body);
    expect(coupon).toMatchObject({ code: 'HTTP10', percent: '10.0000', usedCount: 0 });

    const listed = await kit.panel(token(shop), 'GET', `${base(shop)}/coupons?limit=10`);
    expect(z.object({ items: z.array(Coupon), next: z.undefined().optional() }).parse(listed.body).items.map((c) => c.id)).toContain(coupon.id);
    expect((await kit.panel(token(shop), 'GET', `${base(shop)}/coupons/${coupon.id}`)).status).toBe(200);

    const updated = await kit.panel(token(shop), 'PUT', `${base(shop)}/coupons/${coupon.id}`, { code: 'HTTP-FIXED', kind: 'fixed', amountMinor: '300' });
    expect(Coupon.parse(updated.body)).toMatchObject({ kind: 'fixed', amountMinor: '300', percent: null });

    expect((await kit.panel(token(shop), 'DELETE', `${base(shop)}/coupons/${coupon.id}`)).status).toBe(204);
    expect((await kit.panel(token(shop), 'GET', `${base(shop)}/coupons/${coupon.id}`)).status).toBe(404);
  });

  it('answers 400 for a body that is not a coupon, 409 for a code in use, with a message', async () => {
    const bad = await kit.panel(token(shop), 'POST', `${base(shop)}/coupons`, { code: 'X', kind: 'percent', percent: '5', price: 1 });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'request.invalid' });
    const invalid = await kit.panel(token(shop), 'POST', `${base(shop)}/coupons`, { code: 'Y', kind: 'percent', percent: '500' });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toMatchObject({ code: 'checkout.coupon_value_invalid', message: expect.stringContaining('100') });
    await kit.panel(token(shop), 'POST', `${base(shop)}/coupons`, { code: 'DUP', kind: 'percent', percent: '5' });
    const dup = await kit.panel(token(shop), 'POST', `${base(shop)}/coupons`, { code: 'dup', kind: 'percent', percent: '5' });
    expect(dup.status).toBe(409);
    expect(dup.body).toMatchObject({ code: 'checkout.coupon_code_taken' });
  });

  it('is a 404 from another store, for every route that names an id', async () => {
    const theirs = Coupon.parse((await kit.panel(token(other), 'POST', `${base(other)}/coupons`, { code: 'ABROAD', kind: 'percent', percent: '5' })).body);
    // The shop's owner asks the other store's path: not a member there.
    for (const [method, url] of [
      ['GET', `${base(other)}/coupons`],
      ['GET', `${base(other)}/coupons/${theirs.id}`],
      ['DELETE', `${base(other)}/coupons/${theirs.id}`],
    ] as const) expect((await kit.panel(token(shop), method, url)).status, `${method} ${url}`).toBe(404);
    // And the other store's id under the shop's own path is not found either.
    expect((await kit.panel(token(shop), 'GET', `${base(shop)}/coupons/${theirs.id}`)).status).toBe(404);
    expect((await kit.panel(token(shop), 'PUT', `${base(shop)}/coupons/${theirs.id}`, { code: 'GRAB', kind: 'percent', percent: '1' })).status).toBe(404);
    expect((await kit.panel(token(other), 'GET', `${base(other)}/coupons/${theirs.id}`)).status).toBe(200);
  });

  it('needs a session, and a staff member needs the settings scope', async () => {
    expect((await kit.panel(undefined, 'GET', `${base(shop)}/coupons`)).status).toBe(401);
    const staffer = await kit.newMerchant();
    await kit.h.td.admin.query(
      `INSERT INTO store_members (store_id, account_id, role, staff_groups, created_at) VALUES ($1, $2, 'staff', ARRAY['catalog'], now())`,
      [shop.storeId, staffer.owner.accountId],
    );
    expect((await kit.panel(token(staffer), 'GET', `${base(shop)}/coupons`)).status).toBe(403);
    expect((await kit.panel(token(staffer), 'POST', `${base(shop)}/coupons`, { code: 'NOPE', kind: 'percent', percent: '1' })).status).toBe(403);
    await kit.h.td.admin.query(`UPDATE store_members SET staff_groups = ARRAY['settings'] WHERE store_id = $1 AND account_id = $2`, [shop.storeId, staffer.owner.accountId]);
    expect((await kit.panel(token(staffer), 'GET', `${base(shop)}/coupons`)).status).toBe(200);
    expect((await kit.panel(token(staffer), 'POST', `${base(shop)}/coupons`, { code: 'STAFF-OK', kind: 'percent', percent: '1' })).status).toBe(201);
  });
});

describe('delivery zones and the cash-on-delivery fee', () => {
  it('creates, reads, updates and deletes a zone', async () => {
    const created = await kit.panel(token(shop), 'POST', `${base(shop)}/delivery-zones`, { nameEn: 'Jeddah', nameAr: 'جدة', feeMinor: '3000', freeThresholdMinor: '50000' });
    expect(created.status).toBe(201);
    const zone = Zone.parse(created.body);
    expect(zone).toMatchObject({ feeMinor: '3000', freeThresholdMinor: '50000', active: true });
    const updated = await kit.panel(token(shop), 'PUT', `${base(shop)}/delivery-zones/${zone.id}`, { nameEn: 'Jeddah', feeMinor: '0', active: false });
    expect(Zone.parse(updated.body)).toMatchObject({ feeMinor: '0', freeThresholdMinor: null, active: false });
    const listed = await kit.panel(token(shop), 'GET', `${base(shop)}/delivery-zones`);
    expect(z.object({ items: z.array(Zone) }).parse(listed.body).items.map((i) => i.id)).toContain(zone.id);
    expect((await kit.panel(token(shop), 'DELETE', `${base(shop)}/delivery-zones/${zone.id}`)).status).toBe(204);
    expect((await kit.panel(token(shop), 'GET', `${base(shop)}/delivery-zones/${zone.id}`)).status).toBe(404);
  });

  it('is a 404 from another store', async () => {
    const theirs = Zone.parse((await kit.panel(token(other), 'POST', `${base(other)}/delivery-zones`, { nameEn: 'Abroad', feeMinor: '1' })).body);
    expect((await kit.panel(token(shop), 'GET', `${base(other)}/delivery-zones/${theirs.id}`)).status).toBe(404);
    expect((await kit.panel(token(shop), 'GET', `${base(shop)}/delivery-zones/${theirs.id}`)).status).toBe(404);
    expect((await kit.panel(token(shop), 'DELETE', `${base(shop)}/delivery-zones/${theirs.id}`)).status).toBe(404);
  });

  it('reads and saves the fee, and tells the panel how many zones can take orders', async () => {
    const m = await kit.newMerchant();
    expect((await kit.panel(token(m), 'GET', `${base(m)}/checkout-settings`)).body).toEqual({ codFeeEnabled: false, codFeeMinor: '0', activeZones: 0 });
    const saved = await kit.panel(token(m), 'PUT', `${base(m)}/checkout-settings`, { codFeeEnabled: true, codFeeMinor: '1000' });
    expect(saved.body).toEqual({ codFeeEnabled: true, codFeeMinor: '1000', activeZones: 0 });
    expect((await kit.panel(token(m), 'PUT', `${base(m)}/checkout-settings`, { codFeeEnabled: 'yes', codFeeMinor: '1' })).status).toBe(400);
    expect((await kit.panel(token(m), 'PUT', `${base(m)}/checkout-settings`, { codFeeEnabled: true, codFeeMinor: '-1' })).status).toBe(400);
  });
});
