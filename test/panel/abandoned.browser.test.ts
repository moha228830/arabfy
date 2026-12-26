// The abandoned-carts screen in real Chromium (spec 18.6, ABN-5): each cart with its contact, what is in it, what it
// is worth and its recovery link on the store's own address, what the links brought back counted above the list, and
// the empty state. Arabic and English, light and dark.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { CART, json, luminanceOf, serveM23, type Call } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const ar = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('ar', key, gaps);
const en = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('en', key, gaps);

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];
const calls: Call[] = [];
const ORIGIN = 'https://candles.example.test';
const OPENED = { ...CART, id: 'ct2', phone: null, email: 'omar@example.test', recoveryPath: '/cart/recover/secondTOKENsecondTOKE', recoveredAt: '2030-01-05T12:00:00.000Z' };
const ORDERED = { ...CART, id: 'ct3', phone: '+966500000004', email: null, recoveryPath: '/cart/recover/thirdTOKENthirdTOKENx', recoveredAt: '2030-01-05T12:00:00.000Z', recoveredOrderId: 'o9' };
const world = { items: [CART, OPENED, ORDERED] as Record<string, unknown>[], summary: { abandoned: 3, recovered: 2, recoveredOrders: 1 } };

beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
  rig = await startPanelRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 }, colorScheme: 'light', permissions: ['clipboard-read', 'clipboard-write'] });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (/Failed to load resource/u.test(message.text())) return;
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(`console ${message.type()}: ${message.text()}`);
  });
  await serveM23(context, calls, (call, route) => {
    if (call.path === '/abandoned-carts') return json(route, 200, { items: world.items, summary: world.summary }).then(() => true);
    if (call.path === '/profile') return json(route, 200, { nameAr: 'متجر السلال', nameEn: '', descriptionAr: '', descriptionEn: '', currency: 'SAR', currencyLocked: false, locales: ['ar'], primaryLocale: 'ar', subdomain: 'candles', status: 'active', address: ORIGIN, logo: null }).then(() => true);
    return false;
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

describe('the abandoned carts', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'abandoned@example.com', 'متجر السلال');
  });

  it('shows what the links brought back, then each cart with its contact, its lines, its value and its state', async () => {
    await openPanelAt(page, rig, storeId, 'abandoned');
    const table = page.getByRole('table', { name: ar('abandoned.table') });
    await table.locator('tbody tr').nth(2).waitFor();
    const summary = await page.getByLabel(ar('abandoned.summary')).innerText();
    expect(summary).toContain(ar('abandoned.sum.abandoned'));
    expect(summary).toContain(ar('abandoned.sum.recovered'));
    expect(summary).toContain(ar('abandoned.sum.orders'));
    const waiting = await table.getByRole('row').filter({ hasText: 'noura@example.test' }).innerText();
    expect(waiting).toContain('+966500000003');
    expect(waiting).toContain(ar('abandoned.line', { title: 'شمعة لافندر', quantity: 2 }));
    expect(waiting).toContain('250.00');
    expect(waiting).toContain(ar('abandoned.state.waiting'));
    expect(await table.getByRole('row').filter({ hasText: 'omar@example.test' }).innerText()).toContain(ar('abandoned.state.opened'));
    const ordered = table.getByRole('row').filter({ hasText: '+966500000004' });
    await ordered.getByRole('link', { name: ar('abandoned.state.ordered') }).waitFor();
    expect(await ordered.getByRole('link', { name: ar('abandoned.state.ordered') }).getAttribute('href')).toBe(`#/stores/${storeId}/orders/o9`);
    await page.screenshot({ path: `${SHOTS}abandoned.ar.png` });
  });

  it('gives the recovery link on the store\'s own address, and copies it', async () => {
    const link = page.getByRole('table', { name: ar('abandoned.table') }).getByRole('row').filter({ hasText: 'noura@example.test' }).getByLabel(ar('abandoned.link.label'));
    expect(await link.inputValue()).toBe(`${ORIGIN}/cart/recover/abcDEF123_-tokenTOKEN1`);
    await page.getByRole('table', { name: ar('abandoned.table') }).getByRole('row').filter({ hasText: 'noura@example.test' }).getByRole('button', { name: ar('abandoned.copy') }).click();
    await page.getByText(ar('abandoned.copied')).waitFor();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${ORIGIN}/cart/recover/abcDEF123_-tokenTOKEN1`);
  });

  it('says plainly when there is nothing abandoned', async () => {
    world.items = [];
    world.summary = { abandoned: 0, recovered: 0, recoveredOrders: 0 };
    await openPanelAt(page, rig, storeId, 'abandoned');
    await page.getByText(ar('abandoned.empty')).waitFor();
    world.items = [CART, OPENED, ORDERED];
    world.summary = { abandoned: 3, recovered: 2, recoveredOrders: 1 };
  });
});

describe('both languages, both sides, and a browser that prefers dark', () => {
  it('draws the screen in English with no Arabic of the panel\'s own, left to right, with no sideways scroll', async () => {
    await openPanelAt(page, rig, storeId, 'abandoned', 'en');
    await page.getByRole('table', { name: en('abandoned.table') }).getByText('noura@example.test').waitFor();
    expect(await page.evaluate(() => document.documentElement.dir)).toBe('ltr');
    expect(await arabicOfItsOwn(page, /متجر السلال/gu)).toBeNull();
    expect(await page.getByRole('table', { name: en('abandoned.table') }).innerText()).toContain('Lavender candle × 2');
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: `${SHOTS}abandoned.en.png` });
  });

  it('fits a phone in Arabic, right to left', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await openPanelAt(page, rig, storeId, 'abandoned', 'ar');
    await page.getByRole('table', { name: ar('abandoned.table') }).waitFor();
    expect(await page.evaluate(() => document.documentElement.dir)).toBe('rtl');
    await expectNoSidewaysScroll(page);
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('keeps its light look when the browser asks for dark: dark text on a light page', async () => {
    // The panel is light only (color-scheme: light, spec 16): a browser that prefers dark must not turn it unreadable.
    await page.emulateMedia({ colorScheme: 'dark' });
    await openPanelAt(page, rig, storeId, 'abandoned');
    const table = page.getByRole('table', { name: ar('abandoned.table') });
    await table.waitFor();
    const css = await table.evaluate((el) => ({ text: getComputedStyle(el.querySelector('td') ?? el).color, page: getComputedStyle(document.body).backgroundColor }));
    const drawn = { text: luminanceOf(css.text), page: luminanceOf(css.page) };
    expect(drawn.page).toBeGreaterThan(0.8);
    expect(drawn.text).toBeLessThan(0.4);
    await page.screenshot({ path: `${SHOTS}abandoned.dark-preference.png` });
    await page.emulateMedia({ colorScheme: 'light' });
  });

  it('raised no error on the page or in the console', () => {
    expect(problems).toEqual([]);
  });
});
