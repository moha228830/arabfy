// UI-19: the stock history of a variant (spec 18.5, CAT-24). Against the real routes: every move of the count shows with
// its reason in words, its change, the count after and who made it, newest first, the rest on request; it is reached from
// the variant on the product screen and goes back there; it holds in Arabic and English, a phone and a desktop.
// Run in the `browser` service.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const ar = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('ar', key, gaps);
const en = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('en', key, gaps);

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
let productId = '';
let variantId = '';
let otherVariantId = '';
const problems: string[] = [];

async function call(method: string, path: string, body?: unknown): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  return page.evaluate(
    async ([verb, url, payload]) => {
      const reply = await fetch(url ?? '', {
        method: verb,
        headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'application/json' },
        ...(payload === undefined ? {} : { body: payload }),
      });
      const text = await reply.text();
      return { status: reply.status, body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>) };
    },
    [method, `/v1/stores/${storeId}${path}`, body === undefined ? undefined : JSON.stringify(body)] as const,
  );
}

const rows = (language: 'ar' | 'en' = 'ar'): ReturnType<Page['locator']> => page.getByRole('table', { name: (language === 'ar' ? ar : en)('history.table') }).locator('tbody tr');

beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
  rig = await startPanelRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (/Failed to load resource/u.test(message.text())) return;
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(`console ${message.type()}: ${message.text()}`);
  });
});
afterAll(async () => {
  await browser.close();
  await rig.close();
});

describe('the set-up', () => {
  it('signs up and makes a product whose count has moved more than one page of times', async () => {
    storeId = await signUpWithStore(page, rig, 'history-m22@example.com', 'متجر السجل');
    const made = await call('POST', '/catalog/products', { titleAr: 'كوب', titleEn: 'Mug' });
    productId = String(made.body['id']);
    expect((await call('PUT', `/catalog/products/${productId}/options`, { options: [{ nameAr: 'اللون', nameEn: 'Colour', valuesAr: ['أحمر', 'أزرق'], valuesEn: ['Red', 'Blue'] }] })).status).toBe(200);
    const generated = await call('POST', `/catalog/products/${productId}/variants/generate`, { priceMinor: '2500' });
    expect(generated.status).toBe(200);
    const product = await call('GET', `/catalog/products/${productId}`);
    const variants = product.body['variants'] as { readonly id: string }[];
    variantId = variants[0]?.id ?? '';
    otherVariantId = variants[1]?.id ?? '';
    for (let n = 1; n <= 55; n += 1) expect((await call('PUT', `/inventory/variants/${variantId}/levels`, { available: n })).status).toBe(200);
    const level = ((await call('GET', `/inventory/variants/${variantId}`)).body['levels'] as { readonly version: number }[])[0];
    expect((await call('POST', `/inventory/variants/${variantId}/levels/adjust`, { delta: 4, expectedVersion: level?.version ?? 0 })).status).toBe(200);
    expect((await call('PUT', `/inventory/variants/${otherVariantId}/levels`, { available: 7 })).status).toBe(200);
  });
});

describe('the screen', () => {
  it('lists the moves newest first, each with its reason in words, its change, the count after and who made it', async () => {
    await openPanelAt(page, rig, storeId, `products/${productId}/stock/${variantId}`);
    await rows().first().waitFor();
    expect(await rows().count()).toBe(50);
    const first = rows().first();
    expect(await first.locator('td').nth(1).textContent()).toBe(ar('history.reason.adjust'));
    expect(await first.locator('td').nth(2).textContent()).toBe('+4');
    expect(await first.locator('td').nth(3).textContent()).toBe('59');
    expect(await first.locator('td').nth(4).textContent()).toBe(ar('history.actor.owner'));
    expect(await rows().nth(1).locator('td').nth(1).textContent()).toBe(ar('history.reason.set'));
    expect(await rows().nth(1).locator('td').nth(3).textContent()).toBe('55');
    await page.screenshot({ path: `${SHOTS}m22-history.ar.png`, fullPage: true });
  });

  it('shows the rest on request, with no move twice and none missing', async () => {
    await openPanelAt(page, rig, storeId, `products/${productId}/stock/${variantId}`);
    await rows().first().waitFor();
    await page.getByRole('button', { name: ar('history.more') }).click();
    await expect.poll(() => rows().count()).toBe(56);
    expect(await page.getByRole('button', { name: ar('history.more') }).count()).toBe(0);
    const after = (await rows().locator('td:nth-child(4)').allTextContents()).map(Number);
    expect(after.slice(0, 2)).toEqual([59, 55]);
    expect(after.at(-1)).toBe(1);
    expect(new Set(after).size).toBe(after.length);
  });

  it('is only this variant\'s: the other one shows its own single move', async () => {
    await openPanelAt(page, rig, storeId, `products/${productId}/stock/${otherVariantId}`);
    await rows().first().waitFor();
    expect(await rows().count()).toBe(1);
    expect(await rows().first().locator('td').nth(3).textContent()).toBe('7');
  });

  it('says so when a variant has no moves yet', async () => {
    await openPanelAt(page, rig, storeId, `products/${productId}/stock/00000000-0000-4000-8000-000000000001`);
    await page.getByText(ar('history.empty')).waitFor();
  });

  it('is reached from the variant on the product screen, and goes back to the product', async () => {
    await openPanelAt(page, rig, storeId, `products/${productId}`);
    await page.getByRole('table', { name: ar('variantx.title') }).getByRole('link', { name: ar('variantx.history') }).first().click();
    await page.waitForURL(new RegExp(`/products/${productId}/stock/`, 'u'));
    await rows().first().waitFor();
    await page.getByRole('link', { name: ar('history.back') }).click();
    await page.waitForURL(new RegExp(`/products/${productId}$`, 'u'));
  });
});

describe('both languages, a phone and a desktop', () => {
  for (const [language, width] of [['ar', 390], ['en', 390], ['en', 1280], ['ar', 1280]] as const) {
    it(`${language}, ${String(width)} wide: right way round, no sideways scroll, and no Arabic of the panel's own in English`, async () => {
      await page.setViewportSize({ width, height: 900 });
      await openPanelAt(page, rig, storeId, `products/${productId}/stock/${variantId}`, language);
      await rows(language).first().waitFor();
      expect(await page.evaluate(() => document.documentElement.dir)).toBe(language === 'ar' ? 'rtl' : 'ltr');
      await expectNoSidewaysScroll(page);
      const say = language === 'ar' ? ar : en;
      expect(await rows(language).first().locator('td').nth(1).textContent()).toBe(say('history.reason.adjust'));
      if (language === 'en') expect(await arabicOfItsOwn(page, /متجر السجل/gu), 'Arabic of the panel on an English screen').toBeNull();
      await page.screenshot({ path: `${SHOTS}m22-history.${language}.${String(width)}.png`, fullPage: true });
    });
  }

  it('left no error on the console or the page', () => {
    expect(problems).toEqual([]);
  });
});
