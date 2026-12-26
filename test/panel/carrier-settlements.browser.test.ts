// CAR-17 (spec 18.7.1): the carriers' cash and the apps that carry. On the shipping screen the merchant sees what each carrier collected
// on delivery and has not paid, picks the parcels a payment was for, records it with its date and the carrier's reference, is refused
// more than was collected, and sees the payments recorded. On the apps screen the three carriers show with their fields (keys as
// password fields) and the notification address. Arabic and English, a phone. The routes are answered in the test, which records
// what the screens send. Run in the `browser` service.
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHIPPING_APPS } from '../../src/apps/catalogue.ts';
import { formatMinor } from '../../apps/panel/src/lib/money.ts';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { json, recordOf, type Call } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const tr = (lang: 'ar' | 'en', key: MessageKey, gaps: Record<string, string | number> = {}): string => t(lang, key, gaps);

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];
const calls: Call[] = [];

const PARCELS = [
  { shipmentId: 'sp1', orderId: 'o1', orderNumber: 1001, waybill: '20300001', collectedMinor: '12550' },
  { shipmentId: 'sp2', orderId: 'o2', orderNumber: 1002, waybill: '20300002', collectedMinor: '17450' },
];
const stringOf = (value: unknown): string => (typeof value === 'string' ? value : '');

const world = {
  owed: PARCELS,
  settlements: [] as Record<string, unknown>[],
  refuse: false,
};

const view = (): Record<string, unknown> => ({
  carriers: world.owed.length === 0 ? [] : [{ carrierApp: 'bosta', currency: 'EGP', owedMinor: String(world.owed.reduce((sum, p) => sum + Number(p.collectedMinor), 0)), parcels: world.owed }],
  settlements: world.settlements,
});

/** The carriers as the server lists them to a store: the real manifests, with every key unset. */
const appViews = SHIPPING_APPS.map(({ manifest }) => ({
  id: manifest.id,
  kind: manifest.kind,
  name: manifest.name,
  description: manifest.description,
  countries: manifest.countries,
  currencies: manifest.currencies,
  state: 'installed',
  installable: true,
  events: manifest.events,
  notifyUrl: `https://arabfy.test/v1/apps/store/${manifest.id}/notify`,
  fields: manifest.fields.map((f) => ({ key: f.key, label: f.label, help: f.help ?? null, secret: f.secret, required: f.required, maxLength: f.maxLength, value: f.secret ? null : '', isSet: false, hint: null })),
}));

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
  await context.route(/\/v1\/stores\/[^/]+\/(shipping|delivery-zones|checkout-settings|profile|sales\/carrier-settlements|apps)(\/|\?|$)/u, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const raw = request.postData();
    const call: Call = { method: request.method(), path: url.pathname.replace(/^\/v1\/stores\/[^/]+/u, ''), query: url.search, body: raw === null ? undefined : (JSON.parse(raw) as unknown) };
    calls.push(call);
    const { method, path } = call;
    if (path === '/profile') return json(route, 200, { nameAr: 'متجر الشحن', nameEn: '', descriptionAr: '', descriptionEn: '', currency: 'EGP', currencyLocked: false, locales: ['ar'], primaryLocale: 'ar', subdomain: 'ship', status: 'active', address: 'https://ship.example.test', logo: null });
    if (path === '/checkout-settings') return json(route, 200, { codFeeEnabled: false, codFeeMinor: '0', activeZones: 0 });
    if (path === '/delivery-zones') return json(route, 200, { items: [] });
    if (path === '/shipping/pickup' || path === '/shipping/slots') return json(route, 200, []);
    if (path === '/apps') return json(route, 200, { apps: appViews });
    if (path === '/sales/carrier-settlements' && method === 'GET') return json(route, 200, view());
    if (path === '/sales/carrier-settlements' && method === 'POST') {
      if (world.refuse) return json(route, 409, { code: 'orders.settlement_exceeds', message: 'المبلغ أكبر مما حصّلته الشحنات' });
      const body = recordOf(call.body);
      const ids = Array.isArray(body['shipmentIds']) ? body['shipmentIds'] : [];
      const made = { id: 'st1', carrierApp: 'bosta', amountMinor: stringOf(body['amountMinor']), currency: 'EGP', settledOn: stringOf(body['settledOn']), reference: stringOf(body['reference']), parcelCount: ids.length, createdAt: '2030-01-06T10:00:00.000Z' };
      world.settlements = [made];
      world.owed = world.owed.filter((p) => !ids.includes(p.shipmentId));
      return json(route, 201, made);
    }
    return json(route, 404, { code: 'not_found', message: path });
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

const lastCall = (method: string, path: string): Call | undefined => calls.findLast((c) => c.method === method && c.path === path);
const form = (lang: 'ar' | 'en'): ReturnType<Page['getByRole']> => page.getByRole('form', { name: tr(lang, 'shp.cash.form', { carrier: lang === 'ar' ? 'بوسطة' : 'Bosta' }) });

describe('CAR-17: the carriers’ cash, in Arabic', () => {
  it('signs up through the page and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'cash@example.com', 'متجر الشحن');
  });

  it('shows what the carrier holds, parcel by parcel, all chosen', async () => {
    await openPanelAt(page, rig, storeId, 'shipping', 'ar');
    await form('ar').waitFor();
    const text = (await form('ar').textContent()) ?? '';
    expect(text).toContain(tr('ar', 'shp.cash.owed', { carrier: 'بوسطة', amount: formatMinor('30000', 'EGP', 'ar') }));
    expect(text).toContain('20300001');
    expect(text).toContain('20300002');
    expect(await form('ar').getByRole('checkbox').evaluateAll((boxes) => boxes.map((b) => b instanceof HTMLInputElement && b.checked))).toEqual([true, true]);
    expect(await page.getByText(tr('ar', 'shp.cash.history.empty')).count()).toBe(1);
  });

  it('refuses before sending: no parcel, no amount, a bad date, more than the parcels collected', async () => {
    const f = form('ar');
    const send = (): Promise<void> => f.getByRole('button', { name: tr('ar', 'shp.cash.record') }).click();
    const problem = async (key: MessageKey): Promise<void> => expect(await f.getByRole('alert').textContent()).toContain(tr('ar', key));
    await send();
    await problem('shp.cash.err.amount');
    await f.getByLabel(tr('ar', 'shp.cash.amount')).fill('299.5');
    await send();
    await problem('shp.cash.err.date');
    await f.getByLabel(tr('ar', 'shp.cash.date')).fill('2030-01-06');
    await f.getByLabel(tr('ar', 'shp.cash.amount')).fill('300.01');
    await send();
    await problem('shp.cash.err.exceeds');
    for (const box of await f.getByRole('checkbox').all()) await box.uncheck();
    await send();
    await problem('shp.cash.err.parcels');
    for (const box of await f.getByRole('checkbox').all()) await box.check();
    expect(lastCall('POST', '/sales/carrier-settlements')).toBeUndefined();
  });

  it('shows the server’s refusal when it refuses', async () => {
    const f = form('ar');
    await f.getByLabel(tr('ar', 'shp.cash.amount')).fill('299.5');
    world.refuse = true;
    await f.getByRole('button', { name: tr('ar', 'shp.cash.record') }).click();
    await f.getByText('المبلغ أكبر مما حصّلته الشحنات').waitFor();
    world.refuse = false;
  });

  it('records a payment for the parcels less than they collected, and moves it to the history', async () => {
    const f = form('ar');
    await f.getByLabel(tr('ar', 'shp.cash.reference')).fill('REF-1');
    await f.getByRole('button', { name: tr('ar', 'shp.cash.record') }).click();
    await expect.poll(() => lastCall('POST', '/sales/carrier-settlements')?.body).toEqual({ carrierApp: 'bosta', amountMinor: '29950', settledOn: '2030-01-06', reference: 'REF-1', shipmentIds: ['sp1', 'sp2'] });
    await page.getByText(tr('ar', 'shp.cash.empty')).waitFor();
    const history = page.getByRole('list', { name: tr('ar', 'shp.cash.history') });
    await history.waitFor();
    expect(await history.textContent()).toContain(tr('ar', 'shp.cash.history.row', { date: '2030-01-06', carrier: 'بوسطة', amount: formatMinor('29950', 'EGP', 'ar'), count: 2 }));
    expect(await history.textContent()).toContain('REF-1');
  });
});

describe('CAR-17: the apps screen shows the three carriers', () => {
  it('lists Bosta, Aramex and OTO with their fields, keys as password fields, and the notification address', async () => {
    await openPanelAt(page, rig, storeId, 'apps', 'ar');
    for (const { manifest } of SHIPPING_APPS) {
      const card = page.getByRole('region', { name: manifest.name.ar });
      await card.waitFor();
      const settings = card.getByRole('form');
      for (const field of manifest.fields) {
        const input = settings.getByLabel(field.label.ar, { exact: true });
        expect(await input.getAttribute('type'), `${manifest.id}.${field.key}`).toBe(field.secret ? 'password' : 'text');
      }
      expect(await settings.getByLabel(tr('ar', 'apps.notify.title')).inputValue()).toBe(`https://arabfy.test/v1/apps/store/${manifest.id}/notify`);
      expect(await card.textContent()).toContain(tr('ar', 'apps.notify.hint.shipping'));
    }
  });
});

describe('CAR-17: English, a phone, and no error', () => {
  it('draws the cash and the apps in English with none of the panel’s own Arabic', async () => {
    world.owed = PARCELS;
    world.settlements = [];
    await page.setViewportSize({ width: 390, height: 800 });
    await openPanelAt(page, rig, storeId, 'shipping', 'en');
    await form('en').waitFor();
    expect(await form('en').textContent()).toContain(tr('en', 'shp.cash.owed', { carrier: 'Bosta', amount: formatMinor('30000', 'EGP', 'en') }));
    expect(await arabicOfItsOwn(page, /متجر الشحن/gu)).toBeNull();
    await expectNoSidewaysScroll(page);
    await openPanelAt(page, rig, storeId, 'apps', 'en');
    await page.getByRole('region', { name: 'Aramex' }).waitFor();
    expect(await arabicOfItsOwn(page, /متجر الشحن/gu)).toBeNull();
    await expectNoSidewaysScroll(page);
    expect(problems).toEqual([]);
  });
});
