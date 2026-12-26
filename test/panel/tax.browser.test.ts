// INV-11 (spec 18.8) in real Chromium: the tax settings form and what it sends, the invoice and credit-note lists with their print
// buttons (the page opens from the server's own HTML), the tax lines and the documents on the order page. Arabic and English.
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { AT, json, recordOf, serveM23, type Call } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { detail } from './sales-fixtures.ts';

const ar = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('ar', key, gaps);
const en = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('en', key, gaps);

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];
const calls: Call[] = [];
const lastCall = (method: string, path: string): Call | undefined => calls.findLast((c) => c.method === method && c.path === path);

const SETTINGS = { registered: false, country: 'SA', taxNumber: '', rate: '15', pricesIncludeTax: true, taxShipping: true, taxCodFee: true, sellerNameAr: '', sellerNameEn: '', sellerAddressAr: '', sellerAddressEn: '', currency: 'SAR', supported: true };
const INVOICE = { id: 'i1', number: 'INV-000001', orderId: 'o1', orderNumber: 1001, issuedAt: AT, currency: 'SAR', totalMinor: '11500', taxMinor: '1500', buyer: { name: 'سارة العلي' } };
const NOTE = { id: 'n1', number: 'CN-000001', invoiceId: 'i1', invoiceNumber: 'INV-000001', orderId: 'o1', kind: 'partial', issuedAt: AT, currency: 'SAR', totalMinor: '5750', taxMinor: '750' };
const world = { settings: { ...SETTINGS }, classOf: 'standard', order: detail() };

beforeAll(async () => {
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
  // The tax routes sit under /tax and /sales: one door for both, the rest of the panel's calls left to the real server.
  await context.route(/\/v1\/stores\/[^/]+\/tax(\/|\?|$)/u, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const raw = request.postData();
    const call: Call = { method: request.method(), path: url.pathname.replace(/^\/v1\/stores\/[^/]+/u, ''), query: url.search, body: raw === null ? undefined : (JSON.parse(raw) as unknown) };
    calls.push(call);
    if (call.path === '/tax/settings' && call.method === 'GET') return json(route, 200, world.settings);
    if (call.path === '/tax/settings' && call.method === 'PUT') {
      world.settings = { ...world.settings, ...recordOf(call.body), supported: true, currency: 'SAR' };
      return json(route, 200, world.settings);
    }
    if (call.path.startsWith('/tax/product-classes/') && call.method === 'PUT') {
      world.classOf = String(recordOf(call.body)['taxClass']);
      return json(route, 200, { productId: 'p1', taxClass: world.classOf });
    }
    if (call.path === '/tax/product-classes') return json(route, 200, { [new URLSearchParams(call.query).get('ids') ?? '']: world.classOf });
    return json(route, 404, { code: 'not_found', message: call.path });
  });
  await serveM23(context, calls, (call, route) => {
    const { method, path } = call;
    if (path === '/sales/invoices' && method === 'GET') return json(route, 200, { items: [INVOICE], nextCursor: null }).then(() => true);
    if (path === '/sales/credit-notes' && method === 'GET') return json(route, 200, { items: [NOTE], nextCursor: null }).then(() => true);
    if (/^\/sales\/(invoices|credit-notes)\/[^/]+\/print$/u.test(path)) {
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html dir="${new URLSearchParams(call.query).get('lang') === 'en' ? 'ltr' : 'rtl'}"><body><h1>PRINTED ${path}</h1></body></html>` }).then(() => true);
    }
    if (path === '/sales/orders/o1/documents') return json(route, 200, { invoice: INVOICE, creditNotes: [NOTE] }).then(() => true);
    if (path === '/sales/orders/o1' && method === 'GET') return json(route, 200, world.order).then(() => true);
    if (path === '/sales/orders/o1/history') return json(route, 200, []).then(() => true);
    return false;
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

describe('INV-11: the tax screen', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'tax@example.com', 'متجر الضريبة');
  });

  it('shows the settings of a store that is not registered: a switch and nothing else', async () => {
    await openPanelAt(page, rig, storeId, 'tax');
    const form = page.getByRole('form', { name: ar('tax.settings.title') });
    await form.waitFor();
    expect(await form.getByLabel(ar('tax.settings.number')).count()).toBe(0);
    await expectNoSidewaysScroll(page);
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
  });

  it('sends the settings as typed when the store registers, and says so', async () => {
    const form = page.getByRole('form', { name: ar('tax.settings.title') });
    await form.getByLabel(ar('tax.settings.registered')).check();
    await form.getByLabel(ar('tax.settings.number')).fill('300000000000003');
    await form.getByLabel(ar('tax.settings.nameAr')).fill('مؤسسة النور');
    await form.getByLabel(ar('tax.settings.addressAr')).fill('الرياض');
    await form.getByLabel(ar('tax.settings.inclusive')).uncheck();
    await form.getByRole('button', { name: ar('tax.settings.save') }).click();
    await expect.poll(() => lastCall('PUT', '/tax/settings')?.body).toEqual({ registered: true, country: 'SA', taxNumber: '300000000000003', rate: '15', pricesIncludeTax: false, taxShipping: true, taxCodFee: true, sellerNameAr: 'مؤسسة النور', sellerNameEn: '', sellerAddressAr: 'الرياض', sellerAddressEn: '' });
    await page.getByText(ar('tax.settings.saved')).waitFor();
  });

  it('lists the invoice and the credit note, and a print button opens the page the server drew', async () => {
    const invoices = page.getByRole('table', { name: ar('tax.invoices.table') });
    await invoices.getByRole('row').filter({ hasText: 'INV-000001' }).waitFor();
    expect(await invoices.innerText()).toContain('1001');
    const notes = page.getByRole('table', { name: ar('tax.notes.table') });
    expect(await notes.innerText()).toContain('CN-000001');
    expect(await notes.innerText()).toContain(ar('tax.kind.partial'));
    const opened = context.waitForEvent('page');
    await invoices.getByRole('button', { name: ar('tax.print.ar') }).click();
    const popup = await opened;
    await popup.waitForLoadState();
    expect(await popup.content()).toContain('PRINTED /sales/invoices/i1/print');
    expect(await popup.locator('html').getAttribute('dir')).toBe('rtl');
    expect(lastCall('GET', '/sales/invoices/i1/print')?.query).toBe('?lang=ar');
    await popup.close();
    const second = context.waitForEvent('page');
    await notes.getByRole('button', { name: ar('tax.print.en') }).click();
    const english = await second;
    await english.waitForLoadState();
    expect(await english.locator('html').getAttribute('dir')).toBe('ltr');
    await english.close();
  });
});

describe('INV-11: the order page', () => {
  it('shows VAT inside the total when prices include it, with the invoice and its credit note', async () => {
    world.order = detail({ totalMinor: '14500', tax: { rate: '15', inclusive: true, taxMinor: '1891', addedMinor: '0', deliveryMinor: '0' } });
    await openPanelAt(page, rig, storeId, 'orders/o1');
    await page.getByText(ar('order.tax.included', { rate: '15' })).waitFor();
    const card = page.getByRole('region', { name: ar('order.tax.title') });
    await card.getByText('INV-000001').waitFor();
    expect(await card.innerText()).toContain('CN-000001');
  });

  it('shows VAT as its own line when it is added to the prices', async () => {
    world.order = detail({ totalMinor: '16391', tax: { rate: '15', inclusive: false, taxMinor: '1891', addedMinor: '1891', deliveryMinor: '0' } });
    await openPanelAt(page, rig, storeId, 'orders/o1');
    await page.getByText(ar('order.tax.added', { rate: '15' })).waitFor();
    expect(await page.getByText(ar('order.tax.included', { rate: '15' })).count()).toBe(0);
  });

  it('shows no tax line and no documents card for a store without tax', async () => {
    world.order = detail();
    await openPanelAt(page, rig, storeId, 'orders/o1');
    await page.getByText('1001').first().waitFor();
    expect(await page.getByRole('region', { name: ar('order.tax.title') }).count()).toBe(0);
    expect(await page.getByText(ar('order.tax.added', { rate: '15' })).count()).toBe(0);
  });
});

describe('INV-11: English and the rules every screen is held to', () => {
  it('reads in English with no Arabic of the panel\'s own', async () => {
    await openPanelAt(page, rig, storeId, 'tax', 'en');
    await page.getByRole('form', { name: en('tax.settings.title') }).waitFor();
    await page.getByRole('table', { name: en('tax.invoices.table') }).waitFor();
    expect(await arabicOfItsOwn(page, /متجر الضريبة/gu)).toBeNull();
    await expectNoSidewaysScroll(page);
  });

  it('is in the menu and had no error on the way', async () => {
    await openPanelAt(page, rig, storeId, 'tax');
    expect(await page.getByRole('link', { name: ar('nav.tax') }).count()).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });
});
