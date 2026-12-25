// The sales screens of the store panel in real Chromium (spec 10.3, 10.5, 13): the list of orders and its filters, the
// cash still to collect, one order with only the moves the server allows, the print sheet, and the settings
// (orders, cash fee, zones, coupons, block list). A merchant signs up and makes a store through the real page; the
// orders and checkout routes are answered by a small in-test server (page.route) that keeps the orders and records
// every call, so what the screens SEND is checked exactly. Run in the `browser` service.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { BLOCKED, COUPON, HISTORY, METHODS, ORDER_SETTINGS, ZONE, detail, sheetOf, summary } from './sales-fixtures.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const STORE = 'متجر المبيعات';
const ar = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('ar', key, gaps);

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
const problems: string[] = [];
const calls: Call[] = [];

/** What the in-test server holds; each test sets the part it needs. */
const world = {
  orders: [summary(), summary({ id: 'o2', number: 1002, status: 'confirmed', fulfilmentStatus: 'delivery_failed', paymentStatus: 'collected', paymentMethod: 'manual', overdue: true })] as Record<string, unknown>[],
  more: false,
  order: detail(),
  /** Set for one call: the status and body the next POST of an action gets back. */
  refuse: undefined as { readonly status: number; readonly body: unknown } | undefined,
  activeZones: 0,
  zones: [] as Record<string, unknown>[],
  coupons: [] as Record<string, unknown>[],
  blocked: [] as Record<string, unknown>[],
};

function json(route: Route, status: number, body?: unknown): Promise<void> {
  return route.fulfill(body === undefined ? { status } : { status, contentType: 'application/json', body: JSON.stringify(body) });
}

async function serve(route: Route): Promise<void> {
  const request = route.request();
  const url = new URL(request.url());
  const path = url.pathname.replace(/^\/v1\/stores\/[^/]+/u, '');
  const raw = request.postData();
  const body: unknown = raw === null ? undefined : JSON.parse(raw);
  calls.push({ method: request.method(), path, query: url.search, body });
  const verb = request.method();
  if (path === '/sales/orders' && verb === 'GET') return json(route, 200, { items: world.orders, ...(world.more && !url.searchParams.has('after') ? { next: 'cursor-2' } : {}), limit: 50 });
  if (path === '/sales/orders/to-collect') return json(route, 200, { currency: 'SAR', totalDueMinor: '30000', orders: [{ id: 'o1', number: 1001, customerName: 'سارة العلي', phone: '+966500000001', dueMinor: '15000', currency: 'SAR' }, { id: 'o3', number: 1003, customerName: 'منى', phone: '+966500000003', dueMinor: '15000', currency: 'SAR' }] });
  if (/^\/sales\/orders\/[^/]+$/u.test(path)) return json(route, 200, world.order);
  if (path.endsWith('/history')) return json(route, 200, HISTORY);
  if (path.endsWith('/payments')) return json(route, 200, { currency: 'SAR', entries: [], refunds: [], netCapturedMinor: '0', refundedMinor: '0', refundableMinor: '0' });
  if (path.endsWith('/sheet')) return json(route, 200, sheetOf(world.order));
  if (path.endsWith('/whatsapp')) return json(route, 200, { url: 'https://wa.me/966500000001?text=hello', message: 'hello' });
  if (/^\/sales\/orders\/[^/]+\/[a-z-]+$/u.test(path) && verb === 'POST') {
    if (world.refuse !== undefined) {
      const { status, body: answer } = world.refuse;
      world.refuse = undefined;
      return json(route, status, answer);
    }
    world.order = { ...world.order, status: 'cancelled', paymentStatus: 'refunded', allowedActions: [], refund: { amountMinor: '14500', at: '2030-01-06T10:00:00.000Z' } };
    return json(route, 200, world.order);
  }
  if (path === '/sales/settings') return json(route, 200, body ?? ORDER_SETTINGS);
  if (path === '/sales/blocklist' && verb === 'GET') return json(route, 200, world.blocked);
  if (path === '/sales/blocklist' && verb === 'POST') {
    world.blocked = [{ ...BLOCKED, phone: '+966500000009' }];
    return json(route, 201, world.blocked[0]);
  }
  if (path.startsWith('/sales/blocklist/')) {
    world.blocked = [];
    return json(route, 204);
  }
  if (path === '/payment-methods') return json(route, 200, METHODS);
  if (path === '/checkout-settings') return json(route, 200, verb === 'PUT' ? { ...(typeof body === 'object' ? body : {}), activeZones: world.activeZones } : { codFeeEnabled: false, codFeeMinor: '0', activeZones: world.activeZones });
  if (path === '/delivery-zones' && verb === 'GET') return json(route, 200, { items: world.zones });
  if (path === '/delivery-zones' && verb === 'POST') {
    world.zones = [ZONE];
    world.activeZones = 1;
    return json(route, 201, ZONE);
  }
  if (path === '/coupons' && verb === 'GET') return json(route, 200, { items: world.coupons });
  if (path === '/coupons' && verb === 'POST') {
    world.coupons = [COUPON];
    return json(route, 201, COUPON);
  }
  return json(route, 404, { code: 'not_found', message: path });
}

beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
  rig = await startPanelRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    // A refusal the test asked for (the 409 of a move the server will not make) is logged by the browser as a failed load; it is checked as `refused`.
    if (/Failed to load resource/u.test(message.text())) return;
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(`console ${message.type()}: ${message.text()}`);
  });
  await context.route(/\/v1\/stores\/[^/]+\/(sales|coupons|delivery-zones|checkout-settings)(\/|\?|$)/u, (route) => serve(route));
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

async function open(area: string, language: 'ar' | 'en' = 'ar'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}/${area}`);
  await page.reload();
  await page.waitForSelector('main h1');
}

const lastCall = (method: string, path: string): Call | undefined => calls.findLast((c) => c.method === method && c.path === path);

async function noHorizontalScroll(): Promise<void> {
  const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scroll, 'the screen scrolls sideways').toBeLessThanOrEqual(client ?? 0);
}

describe('the way in', () => {
  it('signs up through the page, makes a store and opens the panel', async () => {
    await page.goto(`${rig.origin}/`);
    await page.click('#ld-signup');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.fill('#email', 'sales@example.com');
    await page.fill('#password', 'correct horse battery');
    await page.click('#auth-submit');
    await page.waitForSelector('#step-codes:not(.hidden)');
    await page.click('#codes-done');
    await page.waitForSelector('#hero-input');
    await page.fill('#hero-input', STORE);
    await page.click('#hero-send');
    await page.waitForURL(/#\/p\//u);
    await page.goto(`${rig.origin}/panel/`);
    await page.getByRole('link', { name: STORE }).click();
    await page.waitForURL(/#\/stores\/[^/]+$/u);
    storeId = /#\/stores\/([^/]+)/u.exec(page.url())?.[1] ?? '';
    expect(storeId).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('has Orders and Settings in the navigation, no longer marked as coming soon', async () => {
    const nav = page.getByRole('navigation', { name: ar('nav.label') });
    await nav.getByRole('link', { name: ar('nav.orders') }).waitFor();
    expect(await nav.getByRole('link', { name: ar('nav.orders') }).textContent()).not.toContain(ar('nav.soon'));
    expect(await nav.getByRole('link', { name: ar('nav.settings') }).textContent()).not.toContain(ar('nav.soon'));
    await nav.getByRole('link', { name: ar('nav.orders') }).click();
    await page.getByRole('heading', { name: ar('orders.title') }).waitFor();
  });
});

describe('the list of orders', () => {
  it('shows each order with the three statuses and marks the late one', async () => {
    await open('orders');
    const table = page.getByRole('table', { name: ar('orders.table') });
    await table.locator('tbody tr').nth(1).waitFor();
    expect(await table.locator('tbody tr').count()).toBe(2);
    const late = table.getByRole('row', { name: /1002/u });
    expect(await late.textContent()).toContain(ar('orders.overdue'));
    expect(await late.textContent()).toContain(ar('fstatus.delivery_failed'));
    expect(await late.textContent()).toContain(ar('pstatus.collected'));
    expect(await table.getByRole('row', { name: /1001/u }).textContent()).not.toContain(ar('orders.overdue'));
    await page.screenshot({ path: `${SHOTS}orders.ar.png` });
  });

  it('asks the server for the filters chosen, and starts again from the first page', async () => {
    await page.getByLabel(ar('orders.filter.status')).selectOption('confirmed');
    await expect.poll(() => lastCall('GET', '/sales/orders')?.query).toContain('status=confirmed');
    await page.getByLabel(ar('orders.filter.payment')).selectOption('pending');
    await expect.poll(() => lastCall('GET', '/sales/orders')?.query).toContain('paymentStatus=pending');
    await page.getByLabel(ar('orders.filter.overdue')).check();
    await expect.poll(() => lastCall('GET', '/sales/orders')?.query).toContain('overdue=true');
    await page.getByLabel(ar('orders.filter.phone')).fill('0500000001');
    await expect.poll(() => lastCall('GET', '/sales/orders')?.query).toContain('phone=0500000001');
    expect(lastCall('GET', '/sales/orders')?.query).not.toContain('after=');
  });

  it('pages by the cursor the server hands back', async () => {
    world.more = true;
    await open('orders');
    await page.getByRole('table', { name: ar('orders.table') }).locator('tbody tr').nth(1).waitFor();
    await page.getByRole('button', { name: ar('page.next') }).click();
    await expect.poll(() => lastCall('GET', '/sales/orders')?.query).toContain('after=cursor-2');
    world.more = false;
  });

  it('shows the cash to collect, with the server’s total, in the second tab', async () => {
    await open('orders');
    await page.getByRole('link', { name: ar('orders.tab.collect') }).click();
    await page.getByRole('heading', { name: ar('collect.title') }).waitFor();
    expect(await page.locator('main').textContent()).toContain('300.00 ر.س');
    expect(await page.getByRole('table', { name: ar('collect.table') }).locator('tbody tr').count()).toBe(2);
  });
});

describe('one order', () => {
  it('shows the lines, the totals, the customer, the history and only the actions the server allows', async () => {
    world.order = detail({ phoneReturns: 2 });
    await open('orders/o1');
    await page.getByRole('heading', { name: ar('order.title', { number: 1001 }) }).waitFor();
    const main = await page.locator('main').textContent();
    for (const text of ['قميص قطني', '145.00 ر.س', 'سارة العلي', 'شارع الأمير سلطان', ar('order.returns.warn', { count: 2 })]) expect(main, text).toContain(text);
    await page.getByRole('list', { name: ar('order.history') }).waitFor();
    const names = await page.getByRole('group', { name: ar('order.actions') }).getByRole('button').allTextContents();
    expect(names).toEqual([ar('oaction.prepare'), ar('oaction.ship'), ar('oaction.cancel')]);
    await page.screenshot({ path: `${SHOTS}order.ar.png`, fullPage: true });
  });

  it('opens WhatsApp from the link the server made, in a new tab that cannot reach the panel', async () => {
    const link = page.getByRole('link', { name: ar('order.whatsapp') });
    await link.waitFor();
    expect(await link.getAttribute('href')).toBe('https://wa.me/966500000001?text=hello');
    expect(await link.getAttribute('target')).toBe('_blank');
    expect(await link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('opens the print sheet in a new tab, and it says it is not a tax invoice', async () => {
    const popup = context.waitForEvent('page');
    await page.getByRole('link', { name: ar('order.print') }).click();
    const sheet = await popup;
    await sheet.waitForSelector('main h1');
    expect(await sheet.locator('main').textContent()).toContain('ليست فاتورة ضريبية');
    await sheet.screenshot({ path: `${SHOTS}order-sheet.ar.png`, fullPage: true });
    await sheet.close();
  });

  it('will not cancel a manually paid order until the refund is ticked, and then sends the tick with the reason', async () => {
    const before = calls.length;
    await page.getByRole('button', { name: ar('oaction.cancel') }).click();
    const form = page.getByRole('form', { name: ar('oaction.cancel') });
    await form.waitFor();
    expect(await form.textContent()).toContain('145.00 ر.س');
    await form.getByLabel(ar('order.reason.optional')).fill('طلب العميل');
    await form.getByRole('button', { name: ar('order.act.confirm.cancel') }).click();
    await form.getByRole('alert').waitFor();
    expect(await form.getByRole('alert').textContent()).toContain(ar('order.refund.required'));
    expect(calls.slice(before).some((c) => c.method === 'POST')).toBe(false);
    await form.getByLabel(ar('order.refund.tick')).check();
    await form.getByRole('button', { name: ar('order.act.confirm.cancel') }).click();
    await page.getByText(ar('ostatus.cancelled')).first().waitFor();
    expect(lastCall('POST', '/sales/orders/o1/cancel')?.body).toEqual({ reason: 'طلب العميل', refundedToCustomer: true });
    expect(await page.getByRole('group', { name: ar('order.actions') }).count()).toBe(0);
    expect(await page.locator('main').textContent()).toContain(ar('order.noActions'));
  });

  it('shows the server’s own sentence when it refuses a move', async () => {
    world.order = detail();
    await open('orders/o1');
    world.refuse = { status: 409, body: { code: 'orders.transition_refused', message: 'لا يمكن تنفيذ هذا الإجراء على الطلب في حالته الحالية' } };
    await page.getByRole('button', { name: ar('oaction.prepare') }).click();
    await page.getByRole('alert').first().waitFor();
    expect(await page.getByRole('alert').first().textContent()).toContain('لا يمكن تنفيذ هذا الإجراء');
  });
});

describe('the settings', () => {
  it('warns that a store with no active delivery zone cannot take orders, until one is added', async () => {
    world.activeZones = 0;
    await open('shipping');
    await page.getByRole('heading', { name: ar('zones.title') }).waitFor();
    await page.getByText(ar('zones.none')).waitFor();
    await page.screenshot({ path: `${SHOTS}settings.ar.png`, fullPage: true });

    const form = page.getByRole('form', { name: ar('zones.new') });
    await form.getByRole('button', { name: ar('zones.create') }).click();
    await form.getByRole('alert').first().waitFor();
    expect(lastCall('POST', '/delivery-zones')).toBeUndefined();

    await form.getByLabel(ar('zones.name.ar')).fill('جدة');
    await form.getByLabel(ar('zones.fee')).fill('15');
    await form.getByRole('button', { name: ar('zones.create') }).click();
    await expect.poll(() => lastCall('POST', '/delivery-zones')?.body).toEqual({ nameAr: 'جدة', feeMinor: '1500', freeThresholdMinor: null, active: true });
    await page.getByText(ar('zones.none')).waitFor({ state: 'detached' });
  });

  it('refuses a bad coupon in the form, and sends a good one in minor units', async () => {
    await open('discounts');
    const form = page.getByRole('form', { name: ar('coupons.new') });
    await form.getByLabel(ar('coupons.code')).fill('two words');
    await form.getByLabel(ar('coupons.percent')).fill('150');
    await form.getByRole('button', { name: ar('coupons.create') }).click();
    await form.getByRole('alert').first().waitFor();
    expect(await form.getByLabel(ar('coupons.code')).getAttribute('aria-invalid')).toBe('true');
    expect(lastCall('POST', '/coupons')).toBeUndefined();

    await form.getByLabel(ar('coupons.code')).fill('WELCOME10');
    await form.getByLabel(ar('coupons.percent')).fill('10');
    await form.getByLabel(ar('coupons.maxUses')).fill('100');
    await form.getByRole('button', { name: ar('coupons.create') }).click();
    await expect.poll(() => lastCall('POST', '/coupons')?.body).toEqual({ code: 'WELCOME10', kind: 'percent', percent: '10', amountMinor: null, maxUses: 100, expiresAt: null });
    await page.getByRole('table', { name: ar('coupons.table') }).getByText('WELCOME10').waitFor();
  });

  it('shows «10%» for a percent coupon (the server keeps «10.0000») and the money for a fixed one, and edits the percent as 10', async () => {
    world.coupons = [{ ...COUPON, percent: '10.0000' }, { ...COUPON, id: 'c2', code: 'FIVE', kind: 'fixed', percent: null, amountMinor: '500' }];
    await open('discounts');
    const table = page.getByRole('table', { name: ar('coupons.table') });
    const ten = table.getByRole('row').filter({ hasText: 'WELCOME10' });
    await ten.waitFor();
    const text = await ten.innerText();
    expect(text).toContain('10%');
    expect(text).not.toContain('بالمئة');
    expect(text).not.toContain('10.0000');
    const five = await table.getByRole('row').filter({ hasText: 'FIVE' }).innerText();
    expect(five).toContain('5.00');
    expect(five).not.toContain('%');
    await ten.getByRole('button', { name: ar('coupons.choose') }).click();
    expect(await page.getByRole('form', { name: ar('coupons.edit') }).getByLabel(ar('coupons.percent')).inputValue()).toBe('10');
    world.coupons = [COUPON];
  });

  it('asks for the end day as written text in the panel\'s own words, in both languages, not a picker in the browser\'s', async () => {
    for (const lang of ['ar', 'en'] as const) {
      await open('discounts', lang);
      const form = page.getByRole('form', { name: t(lang, 'coupons.new') });
      const day = form.getByLabel(t(lang, 'coupons.expires'));
      expect(await day.getAttribute('type')).toBe('text');
      expect(await day.getAttribute('placeholder')).toBe(t(lang, 'coupons.expires.placeholder'));
      expect(await form.innerText()).toContain(lang === 'ar' ? 'سنة-شهر-يوم' : 'year-month-day');
      await form.getByLabel(t(lang, 'coupons.code')).fill('LATER');
      await form.getByLabel(t(lang, 'coupons.percent')).fill('5');
      await day.fill('31/12/2027');
      await form.getByRole('button', { name: t(lang, 'coupons.create') }).click();
      await form.getByText(t(lang, 'coupons.err.expires')).waitFor();
      expect(await day.getAttribute('aria-invalid')).toBe('true');
    }
  });

  it('refuses a time to confirm outside 6 to 168 hours, and saves one inside', async () => {
    await open('settings');
    const form = page.getByRole('form', { name: ar('osettings.title') });
    await form.getByLabel(ar('osettings.timeout')).fill('5');
    await form.getByRole('button', { name: ar('osettings.save') }).click();
    await form.getByRole('alert').first().waitFor();
    expect(lastCall('PUT', '/sales/settings')).toBeUndefined();
    await form.getByLabel(ar('osettings.timeout')).fill('48');
    await form.getByRole('button', { name: ar('osettings.save') }).click();
    await expect.poll(() => lastCall('PUT', '/sales/settings')?.body).toMatchObject({ confirmTimeoutHours: 48 });
  });

  it('adds and removes a blocked number', async () => {
    await open('settings');
    const form = page.getByRole('form', { name: ar('block.new') });
    await form.getByLabel(ar('block.phone')).fill('0500000009');
    await form.getByRole('button', { name: ar('block.add') }).click();
    await expect.poll(() => lastCall('POST', '/sales/blocklist')?.body).toEqual({ phone: '0500000009' });
    await page.getByRole('table', { name: ar('block.table') }).getByRole('button', { name: ar('block.remove') }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: ar('confirm.yes') }).click();
    await expect.poll(() => lastCall('DELETE', '/sales/blocklist/b1')).toBeDefined();
  });
});

describe('both languages, both widths', () => {
  const AREAS = ['orders', 'orders/to-collect', 'orders/o1', 'settings', 'discounts', 'shipping', 'payment'];

  it('draws every sales screen in English with no Arabic of the panel’s own, and no sideways scroll at 375 and 1280', async () => {
    world.order = detail({ phoneReturns: 1 });
    for (const area of AREAS) {
      for (const width of [375, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await open(area, 'en');
        await page.waitForTimeout(150);
        await noHorizontalScroll();
        expect(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir])).toEqual(['en', 'ltr']);
        const own = await page.evaluate(() => {
          const copy = document.body.cloneNode(true);
          if (!(copy instanceof HTMLElement)) return '';
          for (const skip of copy.querySelectorAll('[data-language-name], [aria-hidden="true"]')) skip.remove();
          return copy.textContent ?? '';
        });
        const merchant = /[؀-ۿ]+/gu;
        const leftovers = own.replaceAll(/سارة العلي|منى|جدة|شارع الأمير سلطان|الدور الثاني|قميص قطني|أزرق \/ M|حوّل المبلغ إلى الحساب|متجر المبيعات/gu, '').match(merchant);
        expect(leftovers, `${area} at ${String(width)} has Arabic of its own`).toBeNull();
        if (width === 375) await page.screenshot({ path: `${SHOTS}${area.replaceAll('/', '-')}.en.375.png`, fullPage: true });
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('draws them right to left in Arabic at 375 without scrolling sideways', async () => {
    for (const area of AREAS) {
      await page.setViewportSize({ width: 375, height: 900 });
      await open(area, 'ar');
      await page.waitForTimeout(150);
      await noHorizontalScroll();
      expect(await page.evaluate(() => document.documentElement.dir)).toBe('rtl');
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('did all of it without a script error or a policy violation', () => {
    expect(problems).toEqual([]);
  });
});
