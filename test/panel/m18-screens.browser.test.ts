// UI-17 (and the panel side of UI-14 and UI-16): discounts, shipping and payment are screens of their own, the orders
// list is searched by customer name and by a range of days and pages by cursor, the home shows the orders made apart
// from the cash collected, and the owner pauses and resumes the store from its settings. Real Chromium, light, right to
// left and English, a phone and a desktop. The orders, checkout and pause routes are answered in the test, which
// records what the screens send. Run in the `browser` service.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { COUPON, METHODS, ORDER_SETTINGS, ZONE, summary } from './sales-fixtures.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const STORE = 'متجر الشاشات';
const ar = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('ar', key, gaps);
const en = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('en', key, gaps);

interface Call {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly body: unknown;
}

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
let paused = false;
const problems: string[] = [];
const calls: Call[] = [];
const lastCall = (method: string, path: string): Call | undefined => calls.findLast((c) => c.method === method && c.path === path);

const json = (route: Route, status: number, body?: unknown): Promise<void> => route.fulfill(body === undefined ? { status } : { status, contentType: 'application/json', body: JSON.stringify(body) });
const Stores = z.array(z.looseObject({ id: z.string() }));

async function serve(route: Route): Promise<void> {
  const request = route.request();
  const url = new URL(request.url());
  const path = url.pathname.replace(/^\/v1\/stores\/[^/]+/u, '');
  const raw = request.postData();
  const body: unknown = raw === null ? undefined : JSON.parse(raw);
  calls.push({ method: request.method(), path, query: url.search, body });
  const verb = request.method();
  if (path === '/overview') {
    return json(route, 200, {
      currency: 'SAR',
      timeZone: 'Asia/Riyadh',
      lateAfterHours: 12,
      awaiting: { count: 0, late: 0 },
      orders: { today: { minor: '30000', orders: 2 }, week: { minor: '90000', orders: 6 } },
      sales: { today: { minor: '15000', orders: 1 }, week: { minor: '45000', orders: 3 } },
      setup: { product: true, zone: true, payment: true, published: true },
      lowStock: { count: 0, items: [] },
    });
  }
  if (path === '/sales/orders' && verb === 'GET') {
    const after = url.searchParams.get('after');
    const items = after === 'page-two' ? [summary({ id: 'o3', number: 1003, customerName: 'منى الحربي' })] : [summary(), summary({ id: 'o2', number: 1002, customerName: 'سارة الفهد' })];
    return json(route, 200, { items, ...(after === null ? { next: 'page-two' } : {}), limit: 50 });
  }
  if (path === '/sales/settings') return json(route, 200, verb === 'PUT' ? body : ORDER_SETTINGS);
  if (path === '/sales/blocklist') return json(route, 200, []);
  if (path === '/checkout-settings') return json(route, 200, verb === 'PUT' ? { ...(typeof body === 'object' ? body : {}), activeZones: 1 } : { codFeeEnabled: false, codFeeMinor: '0', activeZones: 1 });
  if (path === '/payment-methods') return json(route, 200, METHODS);
  if (path === '/delivery-zones') return json(route, 200, { items: [ZONE] });
  if (path === '/coupons') return json(route, 200, { items: [COUPON] });
  if (path === '/pause' || path === '/resume') {
    paused = path === '/pause';
    return json(route, 200, { ...(await storeOf()), paused });
  }
  return json(route, 404, { code: 'not_found', message: path });
}

async function storeOf(): Promise<Record<string, unknown>> {
  const stores = Stores.parse(await page.evaluate(async () => (await fetch('/v1/stores', { headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}` } })).json()));
  return { ...stores.find((s) => s.id === storeId), status: 'active' };
}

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
  await context.route(/\/v1\/stores\/[^/]+\/(sales|coupons|delivery-zones|checkout-settings|payment-methods|overview|pause|resume)(\/|\?|$)/u, (route) => serve(route));
  // The store of the list is active, and paused or not as the owner last chose, whatever the real one is.
  await context.route(/\/v1\/stores$/u, async (route) => {
    const real = await route.fetch();
    const list = Stores.parse(await real.json());
    return json(route, 200, list.map((s) => ({ ...s, status: 'active', paused })));
  });
});
afterAll(async () => {
  await browser.close();
  await rig.close();
});

describe('the way in', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'screens@example.com', STORE);
  });

  it('has Discounts, Shipping and Payment in the navigation, each a link to its own address', async () => {
    await openPanelAt(page, rig, storeId, '');
    const nav = page.getByRole('navigation', { name: ar('nav.label') });
    for (const [key, area] of [['nav.discounts', 'discounts'], ['nav.shipping', 'shipping'], ['nav.payment', 'payment']] as const) {
      expect(await nav.getByRole('link', { name: ar(key), exact: true }).getAttribute('href'), key).toBe(`#/stores/${storeId}/${area}`);
    }
  });
});

describe('each its own screen', () => {
  it('Shipping holds the delivery zones and nothing of coupons or payment', async () => {
    await openPanelAt(page, rig, storeId, 'shipping');
    await page.getByRole('heading', { name: ar('zones.title') }).waitFor();
    await page.getByRole('table', { name: ar('zones.table') }).waitFor();
    expect(await page.getByRole('heading', { name: ar('coupons.title') }).count()).toBe(0);
    expect(await page.getByRole('heading', { name: ar('pmethods.title') }).count()).toBe(0);
    await page.screenshot({ path: `${SHOTS}m18-shipping.ar.png`, fullPage: true });
  });

  it('Discounts holds the coupons and nothing of zones or payment', async () => {
    await openPanelAt(page, rig, storeId, 'discounts');
    await page.getByRole('heading', { name: ar('coupons.title') }).waitFor();
    await page.getByText('WELCOME10').waitFor();
    expect(await page.getByRole('heading', { name: ar('zones.title') }).count()).toBe(0);
    expect(await page.getByRole('heading', { name: ar('pmethods.title') }).count()).toBe(0);
    await page.screenshot({ path: `${SHOTS}m18-discounts.ar.png`, fullPage: true });
  });

  it('Payment holds the manual payment words and the payment methods, and saves the words without touching the order settings', async () => {
    await openPanelAt(page, rig, storeId, 'payment');
    await page.getByRole('heading', { name: ar('pmethods.title') }).waitFor();
    expect(await page.getByRole('heading', { name: ar('zones.title') }).count()).toBe(0);
    expect(await page.getByLabel(ar('osettings.timeout')).count()).toBe(0);
    const form = page.getByRole('form', { name: ar('payment.manual.title') });
    await form.getByLabel(ar('osettings.instructions')).fill('حوّل إلى الحساب 123');
    await form.getByRole('button', { name: ar('payment.manual.save') }).click();
    await expect.poll(() => lastCall('PUT', '/sales/settings')?.body).toMatchObject({ manualPaymentInstructions: 'حوّل إلى الحساب 123', confirmTimeoutHours: 24, lineQuantityCap: 10 });
    await page.screenshot({ path: `${SHOTS}m18-payment.ar.png`, fullPage: true });
  });

  it('the sales settings keep the order rules and the block list, and no longer the three above', async () => {
    await openPanelAt(page, rig, storeId, 'settings');
    await page.getByRole('form', { name: ar('osettings.title') }).waitFor();
    expect(await page.getByLabel(ar('osettings.instructions')).count()).toBe(0);
    for (const heading of ['zones.title', 'coupons.title', 'pmethods.title'] as const) expect(await page.getByRole('heading', { name: ar(heading) }).count(), heading).toBe(0);
  });
});

describe('the orders list', () => {
  it('searches by customer name and by a range of days, and asks again from the first page', async () => {
    await openPanelAt(page, rig, storeId, 'orders');
    await page.getByRole('table', { name: ar('orders.table') }).locator('tbody tr').nth(1).waitFor();
    await page.getByLabel(ar('orders.filter.name')).fill('سارة');
    await expect.poll(() => lastCall('GET', '/sales/orders')?.query).toContain(`name=${encodeURIComponent('سارة')}`);
    await page.getByLabel(ar('orders.filter.from')).fill('2030-01-05');
    await page.getByLabel(ar('orders.filter.to')).fill('2030-01-06');
    await expect.poll(() => lastCall('GET', '/sales/orders')?.query ?? '').toMatch(/createdFrom=[^&]+&.*createdBefore=|createdBefore=[^&]+&.*createdFrom=/u);
    const query = new URLSearchParams(lastCall('GET', '/sales/orders')?.query);
    const from = new Date(query.get('createdFrom') ?? '');
    const before = new Date(query.get('createdBefore') ?? '');
    // The range is whole days: the first day from its start, the last day included, so «before» is the start of the day after.
    expect(before.getTime() - from.getTime()).toBe(2 * 24 * 3_600_000);
    expect(query.has('offset')).toBe(false);
    await page.screenshot({ path: `${SHOTS}m18-orders-search.ar.png` });
  });

  it('pages by the cursor the server gave, forward and back', async () => {
    await openPanelAt(page, rig, storeId, 'orders');
    await page.getByRole('table', { name: ar('orders.table') }).locator('tbody tr').nth(1).waitFor();
    await page.getByRole('button', { name: ar('page.next') }).click();
    await expect.poll(() => lastCall('GET', '/sales/orders')?.query).toContain('after=page-two');
    await page.getByText('منى الحربي').waitFor();
    expect(await page.getByRole('button', { name: ar('page.next') }).isDisabled()).toBe(true);
    await page.getByRole('button', { name: ar('page.prev') }).click();
    await page.getByText('سارة العلي').waitFor();
    expect(await page.getByRole('button', { name: ar('page.prev') }).isDisabled()).toBe(true);
  });
});

describe('the home figures', () => {
  it('shows the orders of today and of the week, and the money collected as figures of their own', async () => {
    await openPanelAt(page, rig, storeId, '');
    const cards = page.getByRole('region', { name: ar('home.cards') });
    await cards.waitFor();
    expect(await cards.locator('[data-card="orders-today"] .stat-title').textContent()).toBe(ar('home.card.orders.today'));
    expect(await cards.locator('[data-card="orders-today"] .stat-value').textContent()).toBe('2');
    expect(await cards.locator('[data-card="orders-week"] .stat-value').textContent()).toBe('6');
    expect(await cards.locator('[data-card="today"] .stat-title').textContent()).toBe(ar('home.card.today'));
    expect(ar('home.card.today')).toBe('المحصّل اليوم');
    expect(ar('home.card.orders.today')).toBe('طلبات اليوم');
    expect(await cards.locator('[data-card="orders-today"] .hint').textContent()).toContain('300');
    expect(await cards.locator('[data-card="today"] .hint').textContent()).toContain('1');
    await page.screenshot({ path: `${SHOTS}m18-home-cards.ar.png`, fullPage: true });
  });
});

describe('pausing the store', () => {
  it('asks first, pauses, says so on the home, and resumes', async () => {
    await openPanelAt(page, rig, storeId, 'general');
    const card = page.getByRole('region', { name: ar('pause.title') });
    await card.waitFor();
    await card.getByRole('button', { name: ar('pause.do') }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain(ar('pause.confirm'));
    await dialog.getByRole('button', { name: ar('confirm.no') }).click();
    expect(lastCall('POST', '/pause')).toBeUndefined();
    await card.getByRole('button', { name: ar('pause.do') }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: ar('pause.do') }).click();
    await expect.poll(() => lastCall('POST', '/pause')).toBeDefined();
    await card.getByRole('button', { name: ar('pause.undo') }).waitFor();
    await page.screenshot({ path: `${SHOTS}m18-paused.ar.png`, fullPage: true });
    await openPanelAt(page, rig, storeId, '');
    await page.getByText(ar('pause.banner')).waitFor();
    await openPanelAt(page, rig, storeId, 'general');
    await page.getByRole('region', { name: ar('pause.title') }).getByRole('button', { name: ar('pause.undo') }).click();
    await expect.poll(() => lastCall('POST', '/resume')).toBeDefined();
    await page.getByRole('region', { name: ar('pause.title') }).getByRole('button', { name: ar('pause.do') }).waitFor();
  });
});

describe('both languages, both widths', () => {
  const AREAS = ['', 'discounts', 'shipping', 'payment', 'settings', 'orders', 'general'];
  const MERCHANT = /سارة العلي|سارة الفهد|منى الحربي|جدة|حوّل المبلغ إلى الحساب|حوّل إلى الحساب 123|متجر الشاشات|WELCOME10/gu;

  it('draws every screen in English with no Arabic of the panel\'s own, and no sideways scroll at 375 and 1280', async () => {
    for (const area of AREAS) {
      for (const width of [375, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await openPanelAt(page, rig, storeId, area, 'en');
        await page.waitForTimeout(200);
        await expectNoSidewaysScroll(page);
        expect(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir])).toEqual(['en', 'ltr']);
        expect(await arabicOfItsOwn(page, MERCHANT), `${area} at ${String(width)} has Arabic of its own`).toBeNull();
        if (width === 375) await page.screenshot({ path: `${SHOTS}m18-${area === '' ? 'home' : area}.en.375.png`, fullPage: true });
      }
    }
    expect(en('nav.shipping')).toBe('Shipping');
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('draws them right to left in Arabic at 375 without scrolling sideways', async () => {
    for (const area of AREAS) {
      await page.setViewportSize({ width: 375, height: 900 });
      await openPanelAt(page, rig, storeId, area, 'ar');
      await page.waitForTimeout(200);
      await expectNoSidewaysScroll(page);
      expect(await page.evaluate(() => document.documentElement.dir)).toBe('rtl');
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('did all of it without a script error or a policy violation', () => {
    expect(problems).toEqual([]);
  });
});
