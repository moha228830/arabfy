// The discounts screen in real Chromium (spec 10.2, 18.6, DSC-9): every kind (percent, fixed amount, free shipping,
// buy X get Y), automatic ones with no code, the scope, the conditions and the days it works. What the form SENDS
// is checked exactly; a plain coupon still travels as it always did. Arabic and English, light and dark.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { SEGMENT, json, luminanceOf, recordOf, serveM23, type Call } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { COUPON } from './sales-fixtures.ts';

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
const COLLECTION = '11111111-1111-4111-8111-111111111111';
const PRODUCT = '22222222-2222-4222-8222-222222222222';
const world = { coupons: [] as Record<string, unknown>[] };
const lastCall = (method: string, path: string): Call | undefined => calls.findLast((c) => c.method === method && c.path === path);

const FREE = { ...COUPON, id: 'c2', code: 'SHIPFREE', kind: 'free_shipping', percent: null, usedCount: 0 };
const BXGY = { ...COUPON, id: 'c3', code: 'TWOFORONE', kind: 'buy_x_get_y', percent: null, buyQuantity: 2, getQuantity: 1, getPercent: '100.0000', scope: 'collections', scopeIds: [COLLECTION], combinable: true, usedCount: 1 };
const AUTO = { ...COUPON, id: 'c4', code: null, title: 'Summer sale', kind: 'percent', percent: '15.0000', automatic: true, active: false, minSubtotalMinor: '20000', minQuantity: 2, firstOrderOnly: true, segmentId: SEGMENT.id, perCustomerLimit: 1, startsAt: '2030-06-01T00:00:00.000Z', expiresAt: '2030-08-31T23:59:59.000Z', usedCount: 0 };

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
  await serveM23(context, calls, (call, route) => {
    const { method, path } = call;
    if (path === '/coupons' && method === 'GET') return json(route, 200, { items: world.coupons }).then(() => true);
    if (path === '/coupons' && method === 'POST') return json(route, 201, { ...COUPON, id: 'new', ...recordOf(call.body) }).then(() => true);
    if (/^\/coupons\/[^/]+$/u.test(path) && method === 'PUT') return json(route, 200, { ...COUPON, ...recordOf(call.body) }).then(() => true);
    if (path === '/sales/segments') return json(route, 200, [SEGMENT]).then(() => true);
    if (path === '/catalog/collections') return json(route, 200, [{ id: COLLECTION, handle: 'candles', status: 'active', titleAr: 'الشموع', titleEn: 'Candles', descriptionAr: '', descriptionEn: '', productIds: [] }]).then(() => true);
    if (path === '/catalog/products') return json(route, 200, { items: [{ id: PRODUCT, handle: 'lav', status: 'active', titleAr: 'شمعة لافندر', titleEn: 'Lavender candle', variantCount: 1, version: 1, createdAt: '2030-01-01T00:00:00.000Z' }], total: 1, limit: 100, next: null }).then(() => true);
    return false;
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

const form = (): ReturnType<Page['getByRole']> => page.getByRole('form', { name: ar('coupons.new') });
const sent = (): unknown => lastCall('POST', '/coupons')?.body;

describe('the kinds', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'discounts@example.com', 'متجر الخصومات');
  });

  it('lists a percent, a free shipping, a buy-X-get-Y and an automatic discount, each in its own words', async () => {
    world.coupons = [{ ...COUPON, percent: '10.0000' }, FREE, BXGY, AUTO];
    await openPanelAt(page, rig, storeId, 'discounts');
    const table = page.getByRole('table', { name: ar('coupons.table') });
    await table.getByRole('row').filter({ hasText: 'SHIPFREE' }).waitFor();
    expect(await table.getByRole('row').filter({ hasText: 'WELCOME10' }).innerText()).toContain('10%');
    expect(await table.getByRole('row').filter({ hasText: 'SHIPFREE' }).innerText()).toContain(ar('discounts.value.free_shipping'));
    const bxgy = await table.getByRole('row').filter({ hasText: 'TWOFORONE' }).innerText();
    expect(bxgy).toContain(ar('discounts.value.buy_x_get_y', { buy: 2, get: 1 }));
    expect(bxgy).toContain(ar('discounts.state.combinable'));
    const auto = await table.getByRole('row').filter({ hasText: 'Summer sale' }).innerText();
    expect(auto).toContain('15%');
    expect(auto).toContain(ar('discounts.state.automatic'));
    expect(auto).toContain(ar('discounts.state.off'));
    await page.screenshot({ path: `${SHOTS}discounts.ar.png` });
  });

  it('sends free shipping with no value, and a plain percent coupon exactly as before', async () => {
    await form().getByLabel(ar('coupons.kind')).selectOption('free_shipping');
    expect(await form().getByLabel(ar('coupons.percent')).count()).toBe(0);
    await form().getByLabel(ar('coupons.code')).fill('SHIPIT');
    await form().getByRole('button', { name: ar('coupons.create') }).click();
    await expect.poll(sent).toEqual({ code: 'SHIPIT', kind: 'free_shipping', percent: null, amountMinor: null, maxUses: null, expiresAt: null });
    await form().getByLabel(ar('coupons.kind')).selectOption('percent');
    await form().getByLabel(ar('coupons.code')).fill('TEN');
    await form().getByLabel(ar('coupons.percent')).fill('10');
    await form().getByRole('button', { name: ar('coupons.create') }).click();
    await expect.poll(sent).toEqual({ code: 'TEN', kind: 'percent', percent: '10', amountMinor: null, maxUses: null, expiresAt: null });
  });

  it('sends buy X get Y with its quantities and the collections it covers', async () => {
    await form().getByLabel(ar('coupons.kind')).selectOption('buy_x_get_y');
    await form().getByLabel(ar('coupons.code')).fill('TWO');
    await form().getByRole('button', { name: ar('coupons.create') }).click();
    await form().getByText(ar('discounts.err.buy')).waitFor();
    await form().getByText(ar('discounts.err.get')).waitFor();
    await form().getByLabel(ar('discounts.buy')).fill('٢');
    await form().getByLabel(ar('discounts.get')).fill('1');
    await form().getByLabel(ar('discounts.scope')).selectOption('collections');
    await form().getByRole('button', { name: ar('coupons.create') }).click();
    await form().getByText(ar('discounts.err.scope')).waitFor();
    await form().getByLabel('الشموع').check();
    await form().getByLabel(ar('discounts.combinable')).check();
    await form().getByRole('button', { name: ar('coupons.create') }).click();
    await expect.poll(sent).toEqual({ code: 'TWO', kind: 'buy_x_get_y', percent: null, amountMinor: null, maxUses: null, expiresAt: null, buyQuantity: 2, getQuantity: 1, scope: 'collections', scopeIds: [COLLECTION], combinable: true });
  });

  it('sends an automatic fixed discount with no code, its conditions, its segment and its days', async () => {
    await form().getByLabel(ar('coupons.kind')).selectOption('fixed');
    await form().getByLabel(ar('discounts.automatic')).check();
    expect(await form().getByLabel(ar('coupons.code')).count()).toBe(0);
    await form().getByLabel(ar('coupons.amount')).fill('20');
    await form().getByRole('button', { name: ar('coupons.create') }).click();
    await form().getByText(ar('discounts.err.title')).waitFor();
    await form().getByLabel(ar('discounts.name'), { exact: true }).fill('خصم الصيف');
    await form().getByLabel(ar('discounts.minSubtotal')).fill('200');
    await form().getByLabel(ar('discounts.minQuantity')).fill('2');
    await form().getByLabel(ar('discounts.firstOrderOnly')).check();
    await form().getByLabel(ar('discounts.segment')).selectOption(SEGMENT.id);
    await form().getByLabel(ar('discounts.perCustomer')).fill('1');
    await form().getByLabel(ar('discounts.starts')).fill('2030-06-01');
    await form().getByLabel(ar('coupons.expires')).fill('2030-08-31');
    await form().getByLabel(ar('discounts.active')).uncheck();
    await form().getByRole('button', { name: ar('coupons.create') }).click();
    await expect.poll(sent).toEqual({
      code: null, kind: 'fixed', percent: null, amountMinor: '2000', maxUses: null, expiresAt: '2030-08-31T23:59:59.000Z', title: 'خصم الصيف', automatic: true, active: false,
      startsAt: '2030-06-01T00:00:00.000Z', minSubtotalMinor: '20000', minQuantity: 2, firstOrderOnly: true, segmentId: SEGMENT.id, perCustomerLimit: 1,
    });
  });

  it('opens an existing discount with every value it was saved with, and sends them back unchanged', async () => {
    await openPanelAt(page, rig, storeId, 'discounts');
    const table = page.getByRole('table', { name: ar('coupons.table') });
    await table.getByRole('row').filter({ hasText: 'Summer sale' }).getByRole('button', { name: ar('coupons.choose') }).click();
    const edit = page.getByRole('form', { name: ar('coupons.edit') });
    expect(await edit.getByLabel(ar('coupons.percent')).inputValue()).toBe('15');
    expect(await edit.getByLabel(ar('discounts.name'), { exact: true }).inputValue()).toBe('Summer sale');
    expect(await edit.getByLabel(ar('discounts.minSubtotal')).inputValue()).toBe('200.00');
    expect(await edit.getByLabel(ar('discounts.starts')).inputValue()).toBe('2030-06-01');
    expect(await edit.getByLabel(ar('coupons.expires')).inputValue()).toBe('2030-08-31');
    expect(await edit.getByLabel(ar('discounts.automatic')).isChecked()).toBe(true);
    expect(await edit.getByLabel(ar('discounts.active')).isChecked()).toBe(false);
    expect(await edit.getByLabel(ar('discounts.segment')).inputValue()).toBe(SEGMENT.id);
    await edit.getByRole('button', { name: ar('coupons.save') }).click();
    await expect.poll(() => lastCall('PUT', '/coupons/c4')?.body).toMatchObject({ code: null, kind: 'percent', percent: '15', automatic: true, active: false, title: 'Summer sale', minSubtotalMinor: '20000', minQuantity: 2, firstOrderOnly: true, segmentId: SEGMENT.id, perCustomerLimit: 1, startsAt: '2030-06-01T00:00:00.000Z' });
  });

  it('opens a buy-X-get-Y with its quantities and its collection ticked', async () => {
    const table = page.getByRole('table', { name: ar('coupons.table') });
    await table.getByRole('row').filter({ hasText: 'TWOFORONE' }).getByRole('button', { name: ar('coupons.choose') }).click();
    const edit = page.getByRole('form', { name: ar('coupons.edit') });
    expect(await edit.getByLabel(ar('discounts.buy')).inputValue()).toBe('2');
    expect(await edit.getByLabel(ar('discounts.get')).inputValue()).toBe('1');
    expect(await edit.getByLabel(ar('discounts.getPercent')).inputValue()).toBe('');
    await edit.getByLabel('الشموع').waitFor();
    expect(await edit.getByLabel('الشموع').isChecked()).toBe(true);
  });
});

describe('both languages, both sides, and a browser that prefers dark', () => {
  it('draws the screen in English with no Arabic of the panel\'s own, and no sideways scroll', async () => {
    await openPanelAt(page, rig, storeId, 'discounts', 'en');
    await page.getByRole('table', { name: en('coupons.table') }).getByText('SHIPFREE').waitFor();
    await page.getByRole('form', { name: en('coupons.new') }).getByLabel(en('coupons.kind')).selectOption('buy_x_get_y');
    expect(await page.evaluate(() => document.documentElement.dir)).toBe('ltr');
    expect(await arabicOfItsOwn(page, /متجر الخصومات|العملاء الدائمون|الشموع|شمعة لافندر/gu)).toBeNull();
    await expectNoSidewaysScroll(page);
    expect(await page.getByRole('table', { name: en('coupons.table') }).innerText()).toContain(en('discounts.value.buy_x_get_y', { buy: 2, get: 1 }));
    await page.screenshot({ path: `${SHOTS}discounts.en.png` });
  });

  it('fits a phone in Arabic, right to left', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await openPanelAt(page, rig, storeId, 'discounts', 'ar');
    await page.getByRole('table', { name: ar('coupons.table') }).waitFor();
    expect(await page.evaluate(() => document.documentElement.dir)).toBe('rtl');
    await expectNoSidewaysScroll(page);
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('keeps its light look when the browser asks for dark: dark text in light fields', async () => {
    // The panel is light only (color-scheme: light, spec 16): a browser that prefers dark must not turn it unreadable.
    await page.emulateMedia({ colorScheme: 'dark' });
    await openPanelAt(page, rig, storeId, 'discounts');
    const css = await form().getByLabel(ar('coupons.code')).evaluate((el) => ({ background: getComputedStyle(el).backgroundColor, text: getComputedStyle(el).color }));
    const drawn = { background: luminanceOf(css.background), text: luminanceOf(css.text) };
    expect(drawn.background).toBeGreaterThan(0.8);
    expect(drawn.text).toBeLessThan(0.4);
    await page.screenshot({ path: `${SHOTS}discounts.dark-preference.png` });
    await page.emulateMedia({ colorScheme: 'light' });
  });

  it('raised no error on the page or in the console', () => {
    expect(problems).toEqual([]);
  });
});
