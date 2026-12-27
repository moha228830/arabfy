// ZTC-11: the routes of the unit and the documents: each asks for the scope the use case asks for, answers a store only about itself, and
// the settings route refuses what the app keeps for itself.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createZatcaKit, ZATCA_TEST_OTP, type ZatcaKit } from './kit.ts';
import { STATUSES, SUBMISSIONS, parse } from './shapes.ts';

let kit: ZatcaKit;
beforeAll(async () => {
  kit = await createZatcaKit();
});
afterAll(async () => {
  await kit.close();
});

describe('ZTC-11: the routes', () => {
  it('does the four steps over HTTP and lists the documents', async () => {
    const shop = await kit.saudiShop();
    const base = `/v1/stores/${shop.merchant.storeId}/einvoice`;
    expect((await kit.call(shop, 'GET', `${base}/unit`)).body).toMatchObject({ eligible: true, unit: null });
    expect((await kit.call(shop, 'PUT', `${base}/unit`, kit.details())).status).toBe(200);
    expect((await kit.call(shop, 'POST', `${base}/unit/csid`, { otp: ZATCA_TEST_OTP })).body).toMatchObject({ unit: { state: 'csid_issued' } });
    expect((await kit.call(shop, 'POST', `${base}/unit/checks`)).body).toMatchObject({ unit: { state: 'checked' } });
    expect((await kit.call(shop, 'POST', `${base}/unit/activate`)).body).toMatchObject({ unit: { state: 'active' } });
    const { invoiceId } = await kit.invoice(shop);
    await kit.einvoice.signDue();
    const list = parse(SUBMISSIONS, (await kit.call(shop, 'GET', `${base}/submissions?filter=all`)).body);
    expect(list.items.map((i) => i.documentId)).toEqual([invoiceId]);
    const status = parse(STATUSES, (await kit.call(shop, 'GET', `${base}/status?kind=invoice&ids=${invoiceId}`)).body);
    expect(status[invoiceId]?.state).toBe('pending');
    expect((await kit.call(shop, 'GET', `${base}/attention`)).body).toEqual({ rejected: 0, overdue: 0, pending: 1 });
  });

  it('refuses a caller with no session, and a body that has a field it does not know', async () => {
    const shop = await kit.saudiShop();
    const base = `/v1/stores/${shop.merchant.storeId}/einvoice`;
    expect((await kit.call(shop, 'GET', `${base}/unit`, undefined, null)).status).toBe(401);
    expect((await kit.call(shop, 'PUT', `${base}/unit`, { ...kit.details(), extra: 1 })).status).toBe(400);
    expect((await kit.call(shop, 'POST', `${base}/unit/csid`, { otp: '12' })).status).toBe(400);
  });

  it('answers a store only about itself: another merchant\'s call on this store is a not found', async () => {
    const [one, two] = [await kit.saudiShop(), await kit.saudiShop()];
    const reply = await kit.call(one, 'GET', `/v1/stores/${one.merchant.storeId}/einvoice/unit`, undefined, two.merchant.owner.sessionToken);
    expect(reply.status).toBe(404);
    expect((await kit.call(two, 'PUT', `/v1/stores/${one.merchant.storeId}/einvoice/unit`, kit.details())).status).toBe(404);
  });

  it('speaks Arabic and English in its refusals', async () => {
    const shop = await kit.saudiShop();
    const base = `/v1/stores/${shop.merchant.storeId}/einvoice`;
    const reply = await kit.api.app.inject({ method: 'POST', url: `${base}/unit/csid`, headers: { authorization: `Bearer ${shop.merchant.owner.sessionToken}`, 'accept-language': 'en' }, payload: { otp: '123345' } });
    expect(reply.statusCode).toBe(409);
    expect(reply.body).toMatch(/[A-Za-z]{5}/u);
    const arabic = await kit.api.app.inject({ method: 'POST', url: `${base}/unit/csid`, headers: { authorization: `Bearer ${shop.merchant.owner.sessionToken}`, 'accept-language': 'ar' }, payload: { otp: '123345' } });
    expect(arabic.body).toMatch(/[\u0600-\u06FF]/u);
  });
});
