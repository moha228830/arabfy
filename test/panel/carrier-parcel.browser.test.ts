// CAR-16 (spec 18.7.1): the parcel card with the carrier apps. The merchant chooses a carrier from the apps switched on in the store
// (no app id is typed), makes the waybill, sees its number and its label (a link when the carrier gives an address, a button that
// opens the PDF when it hands the file over), refreshes the tracking and cancels the waybill; in Arabic and English, on a phone,
// with a store that has no carrier app switched on. The order routes are answered in the test, which records what the screen sends.
// Run in the `browser` service.
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, signUpWithStore } from './m18-kit.ts';
import { json, type Call } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { detail } from './sales-fixtures.ts';

const tr = (lang: 'ar' | 'en', key: MessageKey, gaps: Record<string, string | number> = {}): string => t(lang, key, gaps);

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];
const calls: Call[] = [];

const WORDS = (a: string, e: string) => ({ ar: a, en: e });
const app = (id: string, a: string, e: string, state: string) => ({ id, kind: 'shipping', name: WORDS(a, e), description: WORDS('شركة شحن', 'A carrier'), countries: ['EG'], currencies: ['EGP'], state, installable: true, fields: [], notifyUrl: '', events: [] });

const world = {
  version: 3,
  waybill: '',
  carrierApp: '',
  labelUrl: '',
  apps: [app('bosta', 'بوسطة', 'Bosta', 'enabled'), app('aramex', 'أرامكس', 'Aramex', 'enabled'), app('oto', 'OTO', 'OTO', 'paused')],
};

function order(): Record<string, unknown> {
  return detail({
    version: world.version,
    allowedActions: ['prepare', 'ship', 'cancel'],
    shipments: [
      { id: 'sp1', number: 1, status: 'unfulfilled', attempts: 0, cashCollected: false, dueMinor: '0', lines: [{ orderLineId: 'l1', quantity: 2 }], courier: { name: world.waybill === '' ? '' : 'Bosta', trackingNumber: world.waybill }, carrierApp: world.carrierApp, waybill: world.waybill, labelUrl: world.labelUrl },
    ],
    shipmentActions: { sp1: ['prepare'] },
  });
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

async function serve(route: Route): Promise<void> {
  const request = route.request();
  const path = new URL(request.url()).pathname.replace(/^\/v1\/stores\/[^/]+/u, '');
  const raw = request.postData();
  calls.push({ method: request.method(), path, query: '', body: raw === null ? undefined : (JSON.parse(raw) as unknown) });
  const verb = request.method();
  if (path === '/sales/orders/o1' && verb === 'GET') return json(route, 200, order());
  if (path.endsWith('/history')) return json(route, 200, []);
  if (path.endsWith('/whatsapp')) return json(route, 200, { url: 'https://wa.me/966500000001', message: '' });
  if (path.endsWith('/payments')) return json(route, 200, { currency: 'SAR', entries: [], refunds: [], netCapturedMinor: '14500', refundedMinor: '0', refundableMinor: '14500' });
  if (path === '/sales/orders/o1/returns' && verb === 'GET') return json(route, 200, []);
  if (path === '/sales/orders/o1/shipments/sp1/waybill' && verb === 'POST') {
    const sent = textOf((JSON.parse(raw ?? '{}') as Record<string, unknown>)['carrierApp']);
    world.carrierApp = sent;
    world.waybill = '20300001';
    world.labelUrl = sent === 'aramex' ? 'https://ws.aramex.net/labels/20300001.pdf' : '';
    world.version += 1;
    return json(route, 201, order());
  }
  if (path === '/sales/orders/o1/shipments/sp1/waybill' && verb === 'DELETE') {
    world.carrierApp = '';
    world.waybill = '';
    world.labelUrl = '';
    world.version += 1;
    return json(route, 200, order());
  }
  if (path === '/sales/orders/o1/shipments/sp1/tracking/refresh' && verb === 'POST') {
    world.version += 1;
    return json(route, 200, order());
  }
  if (path === '/sales/orders/o1/shipments/sp1/label' && verb === 'GET') {
    return route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4 a label made up for the test' });
  }
  return json(route, 404, { code: 'not_found', message: path });
}

beforeAll(async () => {
  rig = await startPanelRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (/Failed to load resource/u.test(message.text())) return;
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(`console ${message.type()}: ${message.text()}`);
  });
  await context.route(/\/v1\/stores\/[^/]+\/sales(\/|\?|$)/u, (route) => serve(route));
  await context.route(/\/v1\/stores\/[^/]+\/apps$/u, (route) => json(route, 200, { apps: world.apps }));
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

async function open(language: 'ar' | 'en'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}/orders/o1`);
  await page.reload();
  await page.waitForSelector('main h1');
}

const lastCall = (method: string, path: string): Call | undefined => calls.findLast((c) => c.method === method && c.path === path);
const card = (lang: 'ar' | 'en'): ReturnType<Page['getByRole']> => page.getByRole('article', { name: tr(lang, 'shp.parcel.n', { n: 1 }) });
const reset = (): void => {
  world.carrierApp = '';
  world.waybill = '';
  world.labelUrl = '';
  world.apps = [app('bosta', 'بوسطة', 'Bosta', 'enabled'), app('aramex', 'أرامكس', 'Aramex', 'enabled'), app('oto', 'OTO', 'OTO', 'paused')];
};

describe('CAR-16: the carrier on the parcel card, in Arabic', () => {
  it('signs up through the page and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'carriers@example.com', 'متجر الشحن');
  });

  it('offers only the carriers switched on, by name, and asks for a choice before it sends', async () => {
    reset();
    await open('ar');
    const form = card('ar').getByRole('form', { name: tr('ar', 'shp.parcel.waybill.new') });
    await form.waitFor();
    const options = await form.getByLabel(tr('ar', 'shp.parcel.carrier')).locator('option').allTextContents();
    expect(options).toEqual([tr('ar', 'shp.slot.choose'), 'بوسطة', 'أرامكس']);
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.waybill.create') }).click();
    await form.getByText(tr('ar', 'shp.err.carrier')).waitFor();
    expect(lastCall('POST', '/sales/orders/o1/shipments/sp1/waybill')).toBeUndefined();
  });

  it('makes a Bosta waybill, shows its number, and prints the label as a file the session fetched', async () => {
    const form = card('ar').getByRole('form', { name: tr('ar', 'shp.parcel.waybill.new') });
    await form.getByLabel(tr('ar', 'shp.parcel.carrier')).selectOption({ label: 'بوسطة' });
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.waybill.create') }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/shipments/sp1/waybill')?.body).toEqual({ carrierApp: 'bosta' });
    await card('ar').getByText('20300001').first().waitFor();
    expect(await card('ar').getByRole('link', { name: tr('ar', 'shp.parcel.label') }).count()).toBe(0);
    // The page opens the file it fetched with the session in a window of its own; the test notes the address instead of opening a viewer.
    await page.evaluate(() => {
      const opened: string[] = [];
      Reflect.set(window, 'openedByTest', opened);
      window.open = (address) => {
        opened.push(String(address));
        return null;
      };
    });
    await card('ar').getByRole('button', { name: tr('ar', 'shp.parcel.label.print') }).click();
    await expect.poll(() => page.evaluate(() => String(Reflect.get(window, 'openedByTest')))).toMatch(/^blob:/u);
    expect(lastCall('GET', '/sales/orders/o1/shipments/sp1/label')).toBeDefined();
  });

  it('refreshes the tracking and cancels the waybill, which gives back the form', async () => {
    await card('ar').getByRole('button', { name: tr('ar', 'shp.parcel.refresh') }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/shipments/sp1/tracking/refresh')?.body).toEqual({});
    await card('ar').getByRole('button', { name: tr('ar', 'shp.parcel.waybill.cancel') }).click();
    await expect.poll(() => lastCall('DELETE', '/sales/orders/o1/shipments/sp1/waybill') !== undefined).toBe(true);
    await card('ar').getByRole('form', { name: tr('ar', 'shp.parcel.waybill.new') }).waitFor();
  });

  it('links the label of a carrier that gives an address, safely', async () => {
    const form = card('ar').getByRole('form', { name: tr('ar', 'shp.parcel.waybill.new') });
    await form.getByLabel(tr('ar', 'shp.parcel.carrier')).selectOption({ label: 'أرامكس' });
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.waybill.create') }).click();
    const link = card('ar').getByRole('link', { name: tr('ar', 'shp.parcel.label') });
    await link.waitFor();
    expect(await link.getAttribute('href')).toBe('https://ws.aramex.net/labels/20300001.pdf');
    expect(await link.getAttribute('rel')).toContain('noopener');
  });

  it('says so when no carrier app is switched on', async () => {
    world.apps = [app('bosta', 'بوسطة', 'Bosta', 'paused')];
    reset();
    world.apps = [app('bosta', 'بوسطة', 'Bosta', 'paused')];
    await open('ar');
    await card('ar').getByText(tr('ar', 'shp.parcel.carrier.none')).waitFor();
    expect(await card('ar').getByRole('form', { name: tr('ar', 'shp.parcel.waybill.new') }).count()).toBe(0);
  });
});

describe('CAR-16: English, a phone, and no error', () => {
  it('draws the carrier choice and the waybill in English with none of the panel’s own Arabic', async () => {
    reset();
    await page.setViewportSize({ width: 390, height: 800 });
    await open('en');
    const form = card('en').getByRole('form', { name: tr('en', 'shp.parcel.waybill.new') });
    expect(await form.getByLabel(tr('en', 'shp.parcel.carrier')).locator('option').allTextContents()).toEqual([tr('en', 'shp.slot.choose'), 'Bosta', 'Aramex']);
    await form.getByLabel(tr('en', 'shp.parcel.carrier')).selectOption({ label: 'Aramex' });
    await form.getByRole('button', { name: tr('en', 'shp.parcel.waybill.create') }).click();
    await card('en').getByRole('link', { name: tr('en', 'shp.parcel.label') }).waitFor();
    expect(await arabicOfItsOwn(page, /قميص قطني|سارة العلي|شارع الأمير سلطان|جدة|الدور الثاني|دفع يدوي \(تحويل\)|ليست فاتورة ضريبية|متجر الشحن/gu)).toBeNull();
    await expectNoSidewaysScroll(page);
    expect(problems).toEqual([]);
  });
});
