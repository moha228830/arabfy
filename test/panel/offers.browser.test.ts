// UPS-6 (spec 18.15): the offers screen in real Chromium, in Arabic and English: each offer with what its two
// versions did and the word "too few" instead of a winner, a new offer with A and B, start and pause, delete.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { json } from './m23-kit.ts';
import { ar, en, startMarketingRig, type MarketingRig } from './m27b-kit.ts';

const VERSION = { code: 'a', productId: 'p1', variantId: null, percent: 25, headlineAr: 'أضف هذا', headlineEn: 'Add this' };
const OFFER = { id: 'f1', name: 'عرض القهوة', trigger: { kind: 'any', id: null }, startsAt: null, endsAt: null, status: 'draft', splitPercent: 50, versions: [VERSION, { ...VERSION, code: 'b', percent: 10 }] };
const REPORT_VERSIONS = [
  { code: 'a', shown: 8, accepted: 2, revenueMinor: '3000' },
  { code: 'b', shown: 4, accepted: 0, revenueMinor: '0' },
];
const world = { offer: { ...OFFER } as typeof OFFER | undefined };

let m: MarketingRig;
let storeId = '';

beforeAll(async () => {
  m = await startMarketingRig(async (call, route) => {
    const { method, path } = call;
    const reply = async (status: number, body?: unknown): Promise<boolean> => {
      await json(route, status, body);
      return true;
    };
    if (path === '/marketing/offers' && method === 'GET') return reply(200, { items: world.offer === undefined ? [] : [{ offer: world.offer, versions: REPORT_VERSIONS, verdict: 'too_few' }] });
    if (path === '/marketing/offers' && method === 'POST') return reply(201, { id: 'f2' });
    if (world.offer === undefined) return false;
    if (path === '/marketing/offers/f1/activate') world.offer = { ...world.offer, status: 'active' };
    else if (path === '/marketing/offers/f1/pause') world.offer = { ...world.offer, status: 'paused' };
    else if (path === '/marketing/offers/f1' && method === 'DELETE') world.offer = undefined;
    else return false;
    return reply(204);
  });
  await m.context.route(/\/v1\/stores\/[^/]+\/catalog\/(products|collections)(\?|$)/u, async (route) => {
    const products = route.request().url().includes('/catalog/products');
    const product = { id: 'p1', handle: 'coffee', status: 'active', titleAr: 'قهوة', titleEn: 'Coffee', variantCount: 1, version: 1, createdAt: '2030-01-05T10:00:00.000Z' };
    await json(route, 200, products ? { items: [product], total: 1, limit: 100, next: null } : []);
  });
});
afterAll(async () => {
  await m.close();
});

describe('UPS-6: offers after a purchase in the panel', () => {
  it('is in the navigation and shows both versions and that the numbers are too few, in Arabic', async () => {
    storeId = await signUpWithStore(m.page, m.rig, 'offers@example.com', 'متجر العروض');
    await openPanelAt(m.page, m.rig, storeId, 'offers');
    const nav = m.page.getByRole('navigation', { name: ar('nav.label') });
    expect(await nav.getByRole('link', { name: ar('nav.offers'), exact: true }).getAttribute('href')).toBe(`#/stores/${storeId}/offers`);
    const card = m.page.getByRole('article', { name: 'عرض القهوة' });
    await card.waitFor();
    const first = await card.getByRole('row').filter({ hasText: ar('offers.version.a') }).innerText();
    expect(first).toContain('25%');
    expect(await card.innerText()).toContain(ar('offers.verdict.too_few'));
    await expectNoSidewaysScroll(m.page);
  });

  it('makes a new offer with two versions', async () => {
    const form = m.page.getByRole('region', { name: ar('offers.new') });
    await form.getByLabel(ar('offers.name')).fill('عرض جديد للتجربة');
    await form.getByLabel(ar('offers.test')).check();
    for (const code of ['a', 'b'] as const) {
      const group = form.getByRole('group', { name: ar(`offers.version.${code}`) });
      await group.getByLabel(ar('offers.product')).selectOption('p1');
      await group.getByLabel(ar('offers.percent')).fill(code === 'a' ? '20' : '30');
      await group.getByLabel(ar('offers.headline.ar')).fill('أضف القهوة');
      await group.getByLabel(ar('offers.headline.en')).fill('Add coffee');
    }
    await form.getByRole('button', { name: ar('offers.create') }).click();
    await m.page.getByText(ar('offers.created')).waitFor();
    const version = { productId: 'p1', headlineAr: 'أضف القهوة', headlineEn: 'Add coffee' };
    expect(m.last('POST', '/marketing/offers')?.body).toEqual({ name: 'عرض جديد للتجربة', trigger: { kind: 'any', id: null }, startsAt: null, endsAt: null, splitPercent: 50, versions: [{ ...version, percent: 20 }, { ...version, percent: 30 }] });
  });

  it('starts, pauses, and deletes after asking', async () => {
    const card = m.page.getByRole('article', { name: 'عرض القهوة' });
    await card.getByRole('button', { name: ar('offers.activate') }).click();
    await card.getByRole('button', { name: ar('offers.pause') }).click();
    await card.getByText(ar('offers.status.paused')).waitFor();
    await card.getByRole('button', { name: ar('offers.delete') }).click();
    expect(m.last('DELETE', '/marketing/offers/f1')).toBeUndefined();
    await m.page.getByRole('alertdialog').getByRole('button', { name: ar('confirm.yes') }).click();
    await m.page.getByText(ar('offers.empty')).waitFor();
  });

  it('reads in English with no Arabic of its own', async () => {
    world.offer = { ...OFFER };
    await openPanelAt(m.page, m.rig, storeId, 'offers', 'en');
    await m.page.getByRole('article', { name: 'عرض القهوة' }).getByText(en('offers.verdict.too_few')).waitFor();
    // The headline fields' own names say which language they are; the merchant's text is theirs.
    expect(await arabicOfItsOwn(m.page, /متجر العروض|عرض القهوة/gu)).toBeNull();
    await expectNoSidewaysScroll(m.page);
    expect(m.problems).toEqual([]);
  });
});
