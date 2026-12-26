// The customers screens in real Chromium (spec 18.6, CUS-9): the list with its search and segment filter, the
// segments with their rules, one customer with the consent that is never assumed, and the customer card with the
// cash-on-delivery risk on an order's page, in Arabic and English, light and dark. A merchant signs up and makes a
// store through the real page; the routes are answered by a small in-test server that records every call.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { CUSTOMER, CUSTOMER_B, DETAIL, RISK_HIGH, SEGMENT, json, luminanceOf, recordOf, serveM23, type Call } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { detail } from './sales-fixtures.ts';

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
const world = { segments: [SEGMENT] as Record<string, unknown>[], orderCustomer: { customer: CUSTOMER, risk: RISK_HIGH } as Record<string, unknown> };
const lastCall = (method: string, path: string): Call | undefined => calls.findLast((c) => c.method === method && c.path === path);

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
    if (path === '/sales/customers' && method === 'GET') {
      const search = new URLSearchParams(call.query).get('search') ?? '';
      const items = search === '' ? [CUSTOMER, CUSTOMER_B] : [CUSTOMER].filter((c) => c.name.includes(search) || c.phone.includes(search));
      return json(route, 200, { items }).then(() => true);
    }
    if (path === '/sales/customers/cu1' && method === 'GET') return json(route, 200, DETAIL).then(() => true);
    if (path === '/sales/customers/cu1' && method === 'PATCH') {
      const patch = recordOf(call.body);
      return json(route, 200, { ...DETAIL, ...(patch['marketingConsent'] === undefined ? {} : { marketingConsent: patch['marketingConsent'], consentAt: '2030-01-06T10:00:00.000Z', consentSource: 'merchant' }), ...(patch['notes'] === undefined ? {} : { notes: patch['notes'] }), ...(patch['tags'] === undefined ? {} : { tags: patch['tags'] }) }).then(() => true);
    }
    if (path === '/sales/segments' && method === 'GET') return json(route, 200, world.segments).then(() => true);
    if (path === '/sales/segments' && method === 'POST') {
      const made = { ...SEGMENT, id: 'sg2', ...recordOf(call.body), members: 0 };
      world.segments = [...world.segments, made];
      return json(route, 201, made).then(() => true);
    }
    if (path === '/sales/segments/sg1' && method === 'DELETE') {
      world.segments = [];
      return json(route, 204).then(() => true);
    }
    if (path === '/sales/orders/o1' && method === 'GET') return json(route, 200, detail({ paymentMethod: 'cod' })).then(() => true);
    if (path === '/sales/orders/o1/customer') return json(route, 200, world.orderCustomer).then(() => true);
    if (/^\/sales\/orders\/o1\/(history|payments)$/u.test(path)) return json(route, 200, path.endsWith('history') ? [] : { currency: 'SAR', entries: [], refunds: [], netCapturedMinor: '0', refundedMinor: '0', refundableMinor: '0' }).then(() => true);
    if (path === '/sales/orders/o1/whatsapp') return json(route, 404, { code: 'not_found', message: 'none' }).then(() => true);
    return false;
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

describe('the list of customers', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'customers@example.com', 'متجر العملاء');
  });

  it('is in the navigation, shows each customer with the orders and the money, and the consent as it is', async () => {
    await openPanelAt(page, rig, storeId, '');
    const nav = page.getByRole('navigation', { name: ar('nav.label') });
    expect(await nav.getByRole('link', { name: ar('nav.customers'), exact: true }).getAttribute('href')).toBe(`#/stores/${storeId}/customers`);
    expect(await nav.getByRole('link', { name: ar('nav.abandoned'), exact: true }).getAttribute('href')).toBe(`#/stores/${storeId}/abandoned`);
    await openPanelAt(page, rig, storeId, 'customers');
    const table = page.getByRole('table', { name: ar('customers.table') });
    await table.locator('tbody tr').nth(1).waitFor();
    const first = await table.getByRole('row').filter({ hasText: 'سارة العلي' }).innerText();
    expect(first).toContain('+966500000001');
    expect(first).toContain('3');
    expect(first).toContain('450.00');
    expect(first).toContain('vip');
    expect(first).toContain(ar('consent.unknown'));
    expect(await table.getByRole('row').filter({ hasText: 'Omar Test' }).innerText()).toContain(ar('customers.never'));
    await page.screenshot({ path: `${SHOTS}customers.ar.png` });
  });

  it('asks the server for the search and the segment chosen, and says so when nothing matches', async () => {
    await page.getByLabel(ar('customers.search')).fill('سارة');
    await expect.poll(() => lastCall('GET', '/sales/customers')?.query).toContain('search=');
    await page.getByRole('table', { name: ar('customers.table') }).getByText('سارة العلي').waitFor();
    expect(await page.getByRole('table', { name: ar('customers.table') }).locator('tbody tr').count()).toBe(1);
    await page.getByLabel(ar('customers.filter.segment'), { exact: true }).selectOption('sg1');
    await expect.poll(() => lastCall('GET', '/sales/customers')?.query).toContain('segment=sg1');
    await page.getByLabel(ar('customers.search')).fill('zzz');
    await page.getByText(ar('customers.none.match')).waitFor();
  });
});

describe('the segments', () => {
  it('lists each with how many customers it holds, and sends the rule typed in the form as minor units', async () => {
    await openPanelAt(page, rig, storeId, 'customers');
    const table = page.getByRole('table', { name: ar('segments.table') });
    expect(await table.getByRole('row').filter({ hasText: 'العملاء الدائمون' }).innerText()).toContain('4');
    const form = page.getByRole('form', { name: ar('segments.new') });
    await form.getByRole('button', { name: ar('segments.create') }).click();
    await form.getByText(ar('segments.err.name')).waitFor();
    expect(lastCall('POST', '/sales/segments')).toBeUndefined();
    await form.getByLabel(ar('segments.name')).fill('كبار المشترين');
    await form.getByLabel(ar('segments.ordersMin')).fill('٢');
    await form.getByLabel(ar('segments.spentMin')).fill('100');
    await form.getByLabel(ar('segments.tag')).fill('vip');
    await form.getByRole('button', { name: ar('segments.create') }).click();
    await expect.poll(() => lastCall('POST', '/sales/segments')?.body).toEqual({ name: 'كبار المشترين', rules: { ordersMin: 2, spentMinMinor: '10000', tag: 'vip' } });
    await table.getByText('كبار المشترين').waitFor();
  });
});

describe('one customer', () => {
  it('shows the facts, the addresses, the orders and the segments, and never presumes a consent', async () => {
    await openPanelAt(page, rig, storeId, 'customers/cu1');
    await page.getByRole('heading', { name: ar('customer.title', { name: 'سارة العلي' }) }).waitFor();
    const body = await page.locator('main').innerText();
    for (const text of ['+966500000001', 'sara@example.test', 'العملاء الدائمون', 'شارع الملك فهد', 'الرياض', '#1001', '150.00']) expect(body, text).toContain(text);
    expect(await page.getByLabel(ar('customer.consent')).inputValue()).toBe('unknown');
    await page.screenshot({ path: `${SHOTS}customer.ar.png` });
  });

  it('records a consent the merchant was told, sending only that, and shows when and by whom', async () => {
    await page.getByLabel(ar('customer.consent')).selectOption('yes');
    await page.getByRole('button', { name: ar('customer.save') }).click();
    await expect.poll(() => lastCall('PATCH', '/sales/customers/cu1')?.body).toEqual({ marketingConsent: 'yes' });
    await page.getByText(ar('consent.source.merchant'), { exact: false }).waitFor();
  });

  it('saves notes and tags written with commas, and refuses a tag that is too long', async () => {
    await page.getByLabel(ar('customer.tags')).fill('vip، جملة, vip2');
    await page.getByLabel(ar('customer.notes')).fill('اتصل قبل التوصيل');
    await page.getByRole('button', { name: ar('customer.save') }).click();
    await expect.poll(() => lastCall('PATCH', '/sales/customers/cu1')?.body).toEqual({ notes: 'اتصل قبل التوصيل', tags: ['vip', 'جملة', 'vip2'] });
    const before = calls.length;
    await page.getByLabel(ar('customer.tags')).fill('x'.repeat(41));
    await page.getByRole('button', { name: ar('customer.save') }).click();
    await page.getByText(ar('customer.err.tag')).waitFor();
    expect(calls.length).toBe(before);
  });
});

describe('the customer on an order', () => {
  it('shows who bought, the orders and the money, and the risk with its reasons in plain words', async () => {
    await openPanelAt(page, rig, storeId, 'orders/o1');
    const card = page.getByRole('region', { name: ar('ordercustomer.title') });
    await card.waitFor();
    const text = await card.innerText();
    expect(text).toContain('+966500000001');
    expect(text).toContain(ar('risk.level.high'));
    expect(text).toContain(ar('risk.score', { score: 70 }));
    expect(text).toContain(ar('risk.reason.returned_orders', { count: 2 }));
    expect(text).toContain(ar('risk.reason.phone_pattern'));
    expect(text).toContain(ar('risk.reason.completed_orders', { count: 1 }));
    expect(text).toContain(ar('risk.informs'));
    expect(text).not.toContain('{count}');
    await card.getByRole('link', { name: ar('ordercustomer.open') }).click();
    await page.waitForURL(/\/customers\/cu1$/u);
  });

  it('only informs: the card has no button that changes the order, and opening it sends no action', async () => {
    await openPanelAt(page, rig, storeId, 'orders/o1');
    const card = page.getByRole('region', { name: ar('ordercustomer.title') });
    await card.waitFor();
    expect(await card.getByRole('button').count()).toBe(0);
    expect(calls.filter((c) => c.method === 'POST' && c.path.startsWith('/sales/orders/o1/'))).toEqual([]);
  });

  it('says there is no customer record when the order has none, and no risk for an order paid another way', async () => {
    world.orderCustomer = { customer: null, risk: null };
    await openPanelAt(page, rig, storeId, 'orders/o1');
    await page.getByText(ar('ordercustomer.none')).waitFor();
    world.orderCustomer = { customer: CUSTOMER, risk: null };
    await openPanelAt(page, rig, storeId, 'orders/o1');
    await page.getByRole('region', { name: ar('ordercustomer.title') }).waitFor();
    world.orderCustomer = { customer: CUSTOMER, risk: RISK_HIGH };
  });
});

describe('both languages, both sides, and a browser that prefers dark', () => {
  it('draws every screen in English with no Arabic of the panel\'s own, left to right, with no sideways scroll', async () => {
    const own = /سارة العلي|الرياض|شارع الملك فهد[^.]*|العملاء الدائمون|تحب التوصيل مساءً|كبار المشترين|متجر العملاء|جملة|جدة|شارع الأمير سلطان|الدور الثاني|دفع يدوي \(تحويل\)|قميص قطني|أزرق/gu;
    for (const area of ['customers', 'customers/cu1', 'orders/o1']) {
      await openPanelAt(page, rig, storeId, area, 'en');
      await page.waitForLoadState('networkidle');
      expect(await page.evaluate(() => document.documentElement.dir), area).toBe('ltr');
      expect(await arabicOfItsOwn(page, own), area).toBeNull();
      await expectNoSidewaysScroll(page);
    }
    await openPanelAt(page, rig, storeId, 'customers', 'en');
    await page.getByRole('table', { name: en('customers.table') }).waitFor();
    await page.screenshot({ path: `${SHOTS}customers.en.png` });
  });

  it('draws the Arabic screens right to left and fits a phone', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    for (const area of ['customers', 'customers/cu1', 'orders/o1']) {
      await openPanelAt(page, rig, storeId, area, 'ar');
      expect(await page.evaluate(() => document.documentElement.dir), area).toBe('rtl');
      await expectNoSidewaysScroll(page);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('keeps its light look when the browser asks for dark: dark text on a light card, a pill that stands out from it', async () => {
    // The panel is light only (color-scheme: light, spec 16): a browser that prefers dark must not turn it unreadable.
    await page.emulateMedia({ colorScheme: 'dark' });
    await openPanelAt(page, rig, storeId, 'orders/o1');
    const card = page.getByRole('region', { name: ar('ordercustomer.title') });
    await card.waitFor();
    const css = await card.evaluate((el) => {
      const style = getComputedStyle(el);
      const pill = el.querySelector('.pill');
      const pillStyle = pill === null ? undefined : getComputedStyle(pill);
      return { card: style.backgroundColor, text: style.color, pill: pillStyle?.color, pillBackground: pillStyle?.backgroundColor };
    });
    const drawn = { card: luminanceOf(css.card), text: luminanceOf(css.text), pill: css.pill === undefined ? undefined : luminanceOf(css.pill), pillBackground: css.pillBackground === undefined ? undefined : luminanceOf(css.pillBackground) };
    expect(drawn.card).toBeGreaterThan(0.8);
    expect(drawn.text).toBeLessThan(0.4);
    expect(drawn.pill).not.toBeUndefined();
    expect(Math.abs((drawn.pill ?? 0) - (drawn.pillBackground ?? 0))).toBeGreaterThan(0.1);
    await page.screenshot({ path: `${SHOTS}order-customer.dark-preference.png` });
    await page.emulateMedia({ colorScheme: 'light' });
  });

  it('raised no error on the page or in the console', () => {
    expect(problems).toEqual([]);
  });
});
