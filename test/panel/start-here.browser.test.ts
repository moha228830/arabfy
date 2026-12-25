// UI-15: the panel's frame carries a way to the store and to the builder page, and the home carries a «start here»
// checklist (a product, a delivery zone, a payment arrangement, a published store) whose items each open their own
// screen and which goes away once every one is done. The facts come in the one overview answer, set per test here.
// Real Chromium, light, Arabic (right to left) and English. Run in the `browser` service.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const STORE = 'متجر البداية';
const ZERO = { minor: '0', orders: 0 };

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];
let setup = { product: false, zone: false, payment: false, published: false };

const json = (route: Route, status: number, body: unknown): Promise<void> => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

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
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  await page.route('**/v1/stores/*/overview', (route) => {
    return json(route, 200, {
      currency: 'SAR',
      timeZone: 'Asia/Riyadh',
      lateAfterHours: 12,
      awaiting: { count: 0, late: 0 },
      orders: { today: ZERO, week: ZERO },
      sales: { today: ZERO, week: ZERO },
      setup,
      lowStock: { count: 0, items: [] },
    });
  });
});
afterAll(async () => {
  await browser.close();
  await rig.close();
});

describe('the way to the store and to the builder', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'start@example.com', STORE);
  });

  it('has both links in the top bar of every screen of the store, opening the store and the builder page', async () => {
    for (const area of ['', 'orders', 'general']) {
      await openPanelAt(page, rig, storeId, area);
      const bar = page.getByRole('banner');
      const shop = bar.getByRole('link', { name: 'متجرك' });
      const builder = bar.getByRole('link', { name: 'صفحة البناء' });
      await shop.waitFor();
      expect(await builder.getAttribute('href'), area).toBe(`/#/p/${storeId}`);
      expect(await shop.getAttribute('href'), area).toMatch(/^https?:\/\/[^/]+\.stores\.localhost/u);
      expect(await shop.getAttribute('target')).toBe('_blank');
      expect(await shop.getAttribute('rel')).toContain('noopener');
    }
  });

  it('writes them in English, and keeps the bar inside the screen at 375', async () => {
    await openPanelAt(page, rig, storeId, '', 'en');
    const bar = page.getByRole('banner');
    await bar.getByRole('link', { name: 'Your store' }).waitFor();
    await bar.getByRole('link', { name: 'Page builder' }).waitFor();
    await page.setViewportSize({ width: 375, height: 800 });
    await openPanelAt(page, rig, storeId, '', 'en');
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: `${SHOTS}start-bar.en.375.png` });
    await page.setViewportSize({ width: 1280, height: 900 });
  });
});

describe('the «start here» list', () => {
  it('lists what is not done, each item opening its own screen', async () => {
    setup = { product: false, zone: false, payment: false, published: false };
    await openPanelAt(page, rig, storeId, '');
    const list = page.getByRole('region', { name: 'ابدأ هنا' });
    await list.waitFor();
    const hrefs = await list.getByRole('link').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    expect(hrefs).toEqual([`#/stores/${storeId}/products/new`, `#/stores/${storeId}/shipping`, `#/stores/${storeId}/payment`, `#/stores/${storeId}/general`]);
    expect(await list.locator('li').count()).toBe(4);
    await page.screenshot({ path: `${SHOTS}start-here.ar.png`, fullPage: true });
    await list.getByRole('link', { name: /منطقة توصيل/u }).click();
    await page.waitForURL(/\/shipping$/u);
  });

  it('marks what is done and keeps the rest, then goes away when all four are done', async () => {
    setup = { product: true, zone: true, payment: false, published: false };
    await openPanelAt(page, rig, storeId, '');
    const list = page.getByRole('region', { name: 'ابدأ هنا' });
    await list.waitFor();
    expect(await list.locator('li[data-done="true"]').count()).toBe(2);
    expect(await list.locator('li[data-done="false"]').count()).toBe(2);
    setup = { product: true, zone: true, payment: true, published: true };
    await openPanelAt(page, rig, storeId, '');
    await page.locator('.home-cards').waitFor();
    expect(await page.getByRole('region', { name: 'ابدأ هنا' }).count()).toBe(0);
  });

  it('is drawn in English, and takes its facts from the overview alone', async () => {
    setup = { product: false, zone: true, payment: false, published: false };
    await openPanelAt(page, rig, storeId, '', 'en');
    const list = page.getByRole('region', { name: 'Start here' });
    await list.waitFor();
    const asked: string[] = [];
    page.on('request', (request) => asked.push(new URL(request.url()).pathname));
    await page.reload();
    await list.waitFor();
    await list.getByRole('link', { name: /Add your first product/u }).waitFor();
    // The facts come with the overview: no read of the products, the zones or the payment settings is made for them.
    expect(asked.some((path) => path.endsWith('/overview'))).toBe(true);
    expect(asked.filter((path) => /\/(products|delivery-zones|checkout-settings|sales\/settings)(\/|$)/u.test(path))).toEqual([]);
    await page.setViewportSize({ width: 375, height: 800 });
    await openPanelAt(page, rig, storeId, '', 'en');
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: `${SHOTS}start-here.en.375.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('did all of it without a script error', () => {
    expect(problems).toEqual([]);
  });
});
