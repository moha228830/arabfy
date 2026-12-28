// REV-9 (spec 18.15): the reviews screen in real Chromium, in Arabic and English: the publishing settings, the list
// with everything the buyer wrote drawn as text, and approve, reply, hide and delete.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { json, recordOf } from './m23-kit.ts';
import { ar, en, startMarketingRig, type MarketingRig } from './m27b-kit.ts';

const REVIEW = {
  id: 'r1',
  productId: 'p1',
  productTitleAr: 'قهوة مختصة',
  productTitleEn: 'Specialty coffee',
  orderNumber: 1001,
  rating: 4,
  title: '<script>window.hacked=1</script>',
  body: 'طعم ممتاز <img src=x onerror="window.hacked=1">',
  author: 'سارة ع.',
  status: 'pending',
  reply: null as string | null,
  photos: [] as string[],
  createdAt: '2030-01-05T10:00:00.000Z',
};
const world = { review: { ...REVIEW } as typeof REVIEW | undefined, settings: { publishMode: 'hold', invites: true, blockedWords: ['سيئ'] } };

let m: MarketingRig;
let storeId = '';

beforeAll(async () => {
  m = await startMarketingRig(async (call, route) => {
    const { method, path } = call;
    if (path === '/marketing/reviews/settings') {
      if (method === 'PUT') world.settings = { ...world.settings, ...recordOf(call.body) };
      await json(route, 200, world.settings);
      return true;
    }
    if (path === '/marketing/reviews') {
      const items = world.review === undefined ? [] : [world.review];
      await json(route, 200, { items, total: items.length, pageSize: 20 });
      return true;
    }
    if (world.review !== undefined && path === '/marketing/reviews/r1/approve') world.review = { ...world.review, status: 'approved' };
    else if (world.review !== undefined && path === '/marketing/reviews/r1/hide') world.review = { ...world.review, status: 'hidden' };
    else if (world.review !== undefined && path === '/marketing/reviews/r1/reply') world.review = { ...world.review, reply: String(recordOf(call.body)['text']) };
    else if (path === '/marketing/reviews/r1' && method === 'DELETE') world.review = undefined;
    else return false;
    await json(route, 204);
    return true;
  });
});
afterAll(async () => {
  await m.close();
});

describe('REV-9: moderating reviews in the panel', () => {
  it('is in the navigation and draws what the buyer wrote as text, in Arabic', async () => {
    storeId = await signUpWithStore(m.page, m.rig, 'reviews@example.com', 'متجر التقييمات');
    await openPanelAt(m.page, m.rig, storeId, 'reviews');
    const nav = m.page.getByRole('navigation', { name: ar('nav.label') });
    expect(await nav.getByRole('link', { name: ar('nav.reviews'), exact: true }).getAttribute('href')).toBe(`#/stores/${storeId}/reviews`);
    const card = m.page.getByRole('article', { name: 'قهوة مختصة' });
    await card.waitFor();
    const text = await card.innerText();
    expect(text).toContain('<script>window.hacked=1</script>');
    expect(text).toContain('<img src=x');
    expect(text).toContain(ar('reviews.status.pending'));
    expect(await m.page.evaluate('window.hacked')).toBeUndefined();
    await expectNoSidewaysScroll(m.page);
  });

  it('saves the publishing settings', async () => {
    await m.page.getByLabel(ar('reviews.publishMode'), { exact: true }).selectOption('auto');
    await m.page.getByLabel(ar('reviews.words')).fill('سيئ\n  رديء  \n');
    await m.page.getByRole('button', { name: ar('reviews.save') }).click();
    await m.page.getByText(ar('reviews.saved')).waitFor();
    expect(m.last('PUT', '/marketing/reviews/settings')?.body).toEqual({ publishMode: 'auto', invites: true, blockedWords: ['سيئ', 'رديء'] });
  });

  it('approves, replies once, hides, and deletes after asking', async () => {
    const card = m.page.getByRole('article', { name: 'قهوة مختصة' });
    await card.getByRole('button', { name: ar('reviews.approve') }).click();
    await card.getByText(ar('reviews.status.approved')).waitFor();
    await card.getByLabel(ar('reviews.reply')).fill('شكرًا لك');
    await card.getByRole('button', { name: ar('reviews.reply.send') }).click();
    // Exactly the published reply's heading: the form's own label starts with the same word.
    await card.getByText(`${ar('reviews.replied')}:`, { exact: true }).waitFor();
    expect(await card.innerText()).toContain('شكرًا لك');
    expect(await card.getByLabel(ar('reviews.reply')).count()).toBe(0);
    await card.getByRole('button', { name: ar('reviews.hide') }).click();
    await card.getByText(ar('reviews.status.hidden')).waitFor();
    await card.getByRole('button', { name: ar('reviews.delete') }).click();
    expect(m.last('DELETE', '/marketing/reviews/r1')).toBeUndefined();
    await m.page.getByRole('alertdialog').getByRole('button', { name: ar('confirm.yes') }).click();
    await m.page.getByText(ar('reviews.empty')).waitFor();
    expect(m.last('DELETE', '/marketing/reviews/r1')).toBeDefined();
  });

  it('reads in English with no Arabic of its own', async () => {
    world.review = { ...REVIEW, title: 'Lovely', body: 'Great taste', author: 'Sara A.' };
    await openPanelAt(m.page, m.rig, storeId, 'reviews', 'en');
    await m.page.getByRole('article', { name: 'Specialty coffee' }).waitFor();
    await m.page.getByRole('button', { name: en('reviews.approve') }).waitFor();
    expect(await arabicOfItsOwn(m.page, /متجر التقييمات|سيئ|رديء|قهوة مختصة/gu)).toBeNull();
    await expectNoSidewaysScroll(m.page);
    expect(m.problems).toEqual([]);
  });
});
