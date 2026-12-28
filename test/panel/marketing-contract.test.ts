// The marketing screens against the REAL routes (spec 18.15): the panel's own typed client, with its paths, bodies and
// schemas, asks the composed reviews, campaigns and offers on Postgres. A refusal or a parse failure here is a defect
// between the panel and the server, which the screen tests (answered by the test) cannot see.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHttp } from '../../apps/panel/src/api/http.ts';
import { createEngagementApi } from '../../apps/panel/src/api/engagement-api.ts';
import { startOffers, type OffersKit, type Product, type Shop } from '../offers/kit.ts';
import { ACCOUNT_A, createFixture, type Fixture } from '../support/http-fixture.ts';
import { routesOf } from '../../src/compose/feature.ts';

let kit: OffersKit;
let fx: Fixture;
let shop: Shop;
let extra: Product;
let api: ReturnType<typeof createEngagementApi>;

beforeAll(async () => {
  kit = await startOffers();
  ({ shop, extra } = await kit.shop());
  fx = await createFixture({ bare: true, extra: routesOf(kit.m27b.features) });
  const token = fx.join(ACCOUNT_A, shop.owner);
  const door: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (['GET', 'POST', 'PUT', 'DELETE'] as const).find((m) => m === (init?.method ?? 'GET')) ?? 'GET';
    const response = await fx.server.app.inject({ method, url, headers: Object.fromEntries(new Headers(init?.headers).entries()), ...(typeof init?.body === 'string' ? { payload: init.body } : {}) });
    return new Response(response.statusCode === 204 ? null : response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
  };
  api = createEngagementApi(createHttp({ fetch: door, token: () => token, language: () => 'ar' }));
});
afterAll(async () => {
  await fx.server.close();
  await kit.close();
});

describe('the panel’s marketing client against the real routes', () => {
  it('reads and changes reviews and their settings', async () => {
    const settings = await api.reviews.settings(shop.storeId);
    expect(await api.reviews.saveSettings(shop.storeId, { ...settings, blockedWords: ['سيئ'] })).toMatchObject({ blockedWords: ['سيئ'] });
    const bought = await kit.buy(shop);
    await kit.deliver(shop, bought.orderId);
    await kit.send(await kit.linkPath(shop, bought.orderId), { line: bought.lineId, rating: '4', body: 'جيد' });
    const listed = await api.reviews.list(shop.storeId, { page: 1, status: 'pending' });
    const id = listed.items[0]?.id ?? '';
    expect(listed.items).toHaveLength(1);
    await api.reviews.approve(shop.storeId, id);
    await api.reviews.reply(shop.storeId, id, 'شكرًا');
    await api.reviews.hide(shop.storeId, id);
    await api.reviews.remove(shop.storeId, id);
    expect((await api.reviews.list(shop.storeId, {})).items).toEqual([]);
  });

  it('writes, previews, tests, sends, pauses and resumes a campaign', async () => {
    const content = { ar: { subject: 'عرض', blocks: [{ type: 'text' as const, text: 'خصم' }, { type: 'products' as const, productIds: [extra.productId] }] } };
    const { id } = await api.campaigns.create(shop.storeId, { name: 'حملة', segmentId: null, content });
    await api.campaigns.update(shop.storeId, id, { name: 'حملة ٢', segmentId: null, content });
    expect((await api.campaigns.list(shop.storeId)).items).toHaveLength(1);
    expect((await api.campaigns.get(shop.storeId, id)).campaign.name).toBe('حملة ٢');
    expect((await api.campaigns.preview(shop.storeId, id, 'ar')).subject).toBe('عرض');
    expect((await api.campaigns.test(shop.storeId, id, 'ar')).to).toBe('owner@example.com');
    await api.campaigns.send(shop.storeId, id, '2090-01-01T00:00:00.000Z');
    await api.campaigns.pause(shop.storeId, id);
    await api.campaigns.resume(shop.storeId, id);
    const draft = await api.campaigns.create(shop.storeId, { name: 'تُحذف', segmentId: null, content });
    await api.campaigns.remove(shop.storeId, draft.id);
  });

  it('makes, starts, reads, pauses and deletes an offer', async () => {
    const version = { productId: extra.productId, percent: 10, headlineAr: 'أضف', headlineEn: 'Add' };
    const { id } = await api.offers.create(shop.storeId, { name: 'عرض', trigger: { kind: 'any', id: null }, startsAt: null, endsAt: null, splitPercent: 50, versions: [version, { ...version, percent: 20 }] });
    await api.offers.activate(shop.storeId, id);
    const [report] = (await api.offers.list(shop.storeId)).items;
    expect(report?.verdict).toBe('too_few');
    await api.offers.pause(shop.storeId, id);
    await api.offers.remove(shop.storeId, id);
    expect((await api.offers.list(shop.storeId)).items).toEqual([]);
  });
});
