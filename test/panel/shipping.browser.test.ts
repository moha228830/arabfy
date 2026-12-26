// SHP-15: the shipping screen in real Chromium (spec 18.7). A merchant sets the methods and bands of a zone, the areas it reaches, a
// pickup place with its weekly hours and a run of windows, in Arabic and in English, right to left and left to right. The server
// is a small in-test one that keeps what was made and records every call, so what the forms SEND is checked exactly.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { json, luminanceOf, recordOf, serveM23, type Call } from './m23-kit.ts';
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

const ZONE = { id: 'z1', nameAr: 'جدة', nameEn: 'Jeddah', feeMinor: '1500', freeThresholdMinor: null, active: true, createdAt: '2030-01-05T10:00:00.000Z' };
const world = {
  methods: [] as Record<string, unknown>[],
  areas: [] as Record<string, unknown>[],
  locations: [] as Record<string, unknown>[],
  slots: [] as Record<string, unknown>[],
};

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
  await context.route(/\/v1\/stores\/[^/]+\/(shipping|delivery-zones|checkout-settings|profile)(\/|\?|$)/u, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const raw = request.postData();
    const call: Call = { method: request.method(), path: url.pathname.replace(/^\/v1\/stores\/[^/]+/u, ''), query: url.search, body: raw === null ? undefined : (JSON.parse(raw) as unknown) };
    calls.push(call);
    const { method, path } = call;
    const body = recordOf(call.body);
    if (path === '/profile') return json(route, 200, { nameAr: 'متجر الشحن', nameEn: '', descriptionAr: '', descriptionEn: '', currency: 'SAR', currencyLocked: false, locales: ['ar'], primaryLocale: 'ar', subdomain: 'ship', status: 'active', address: 'https://ship.example.test', logo: null });
    if (path === '/checkout-settings') return json(route, 200, { codFeeEnabled: false, codFeeMinor: '0', activeZones: 1 });
    if (path === '/delivery-zones') return json(route, 200, { items: [ZONE] });
    if (path === '/shipping/zones/z1/methods' && method === 'GET') return json(route, 200, world.methods);
    if (path === '/shipping/zones/z1/methods' && method === 'POST') {
      const made = { id: `m${String(world.methods.length + 1)}`, zoneId: 'z1', feeMinor: null, freeThresholdMinor: null, bands: [], position: 0, ...body };
      world.methods = [...world.methods, made];
      return json(route, 201, made);
    }
    if (path.startsWith('/shipping/zones/z1/methods/') && method === 'DELETE') {
      world.methods = world.methods.filter((m) => !path.endsWith(`/${String(m['id'])}`));
      return json(route, 204);
    }
    if (path === '/shipping/zones/z1/areas' && method === 'GET') return json(route, 200, world.areas);
    if (path === '/shipping/zones/z1/areas' && method === 'POST') {
      const made = { id: `a${String(world.areas.length + 1)}`, zoneId: 'z1', region: '', city: '', ...body };
      world.areas = [...world.areas, made];
      return json(route, 201, made);
    }
    if (path === '/shipping/pickup' && method === 'GET') return json(route, 200, world.locations);
    if (path === '/shipping/pickup' && method === 'POST') {
      const made = { id: 'pl1', archived: false, ...body };
      world.locations = [made];
      return json(route, 201, made);
    }
    if (path === '/shipping/slots' && method === 'GET') return json(route, 200, world.slots);
    if (path === '/shipping/slots' && method === 'POST') {
      const made = { id: 's1', booked: 0, active: true, ...body };
      world.slots = [made];
      return json(route, 201, [made]);
    }
    if (path.startsWith('/shipping/slots/') && method === 'PATCH') {
      world.slots = world.slots.map((s) => ({ ...s, active: body['active'] === true }));
      return json(route, 204);
    }
    return json(route, 404, { code: 'not_found', message: path });
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

const zoneRow = (): ReturnType<Page['locator']> => page.getByRole('table', { name: ar('zones.table') }).locator('tbody tr').first();

describe('SHP-15: the shipping screen, in Arabic', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'shipping@example.com', 'متجر الشحن');
  });

  it('opens a zone and shows its methods, its areas, the pickup places and the windows', async () => {
    await openPanelAt(page, rig, storeId, 'shipping');
    await zoneRow().getByRole('button', { name: ar('zones.choose') }).click();
    await page.getByRole('region', { name: ar('shp.methods.title') }).waitFor();
    await page.getByRole('region', { name: ar('shp.areas.title') }).waitFor();
    await page.getByRole('heading', { name: ar('shp.pickup.title') }).waitFor();
    await page.getByRole('heading', { name: ar('shp.slots.title') }).waitFor();
    expect(await page.getByRole('region', { name: ar('shp.methods.title') }).textContent()).toContain(ar('shp.methods.empty'));
    await page.screenshot({ path: `${SHOTS}shipping.ar.png`, fullPage: true });
  });

  it('sends a weight method with its bands as typed, the last one open, and lists it with its bands', async () => {
    const section = page.getByRole('region', { name: ar('shp.methods.title') });
    const form = section.getByRole('form', { name: ar('shp.method.new') });
    await form.getByLabel(ar('zones.name.ar')).fill('شحن سريع');
    await form.getByLabel(ar('zones.name.en')).fill('Express');
    await form.getByLabel(ar('shp.col.kind')).selectOption('weight');
    const first = form.getByRole('group', { name: ar('shp.band.n', { n: 1 }) });
    await first.getByLabel(ar('shp.band.upTo')).fill('500');
    await first.getByLabel(ar('shp.band.fee')).fill('10');
    await form.getByRole('button', { name: ar('shp.band.add') }).click();
    const second = form.getByRole('group', { name: ar('shp.band.n', { n: 2 }) });
    await second.getByLabel(ar('shp.band.fee')).fill('20.50');
    await form.getByRole('button', { name: ar('shp.method.create') }).click();
    await expect.poll(() => lastCall('POST', '/shipping/zones/z1/methods')?.body).toEqual({
      nameAr: 'شحن سريع', nameEn: 'Express', kind: 'weight', active: true, bands: [{ upTo: '500', feeMinor: '1000' }, { upTo: null, feeMinor: '2050' }],
    });
    const table = section.getByRole('table', { name: ar('shp.methods.table') });
    await table.waitFor();
    const row = await table.locator('tbody tr').first().textContent();
    expect(row).toContain('شحن سريع');
    expect(row).toContain(ar('shp.kind.weight'));
    expect(row).toContain('500 g');
    expect(row).toContain('∞');
  });

  it('will not send bands whose limits do not rise, nor a fixed fee that is not a number', async () => {
    const form = page.getByRole('region', { name: ar('shp.methods.title') }).getByRole('form', { name: ar('shp.method.new') });
    const before = calls.filter((c) => c.method === 'POST').length;
    await form.getByLabel(ar('zones.name.en')).fill('Bad');
    await form.getByLabel(ar('shp.col.kind')).selectOption('weight');
    const first = form.getByRole('group', { name: ar('shp.band.n', { n: 1 }) });
    await first.getByLabel(ar('shp.band.upTo')).fill('500');
    await first.getByLabel(ar('shp.band.fee')).fill('10');
    await form.getByRole('button', { name: ar('shp.band.add') }).click();
    const second = form.getByRole('group', { name: ar('shp.band.n', { n: 2 }) });
    await second.getByLabel(ar('shp.band.upTo')).fill('400');
    await second.getByLabel(ar('shp.band.fee')).fill('20');
    await form.getByRole('button', { name: ar('shp.method.create') }).click();
    expect(await form.getByRole('alert').textContent()).toContain(ar('shp.err.rising'));
    await form.getByLabel(ar('shp.col.kind')).selectOption('fixed');
    await form.getByLabel(ar('zones.fee')).fill('abc');
    await form.getByRole('button', { name: ar('shp.method.create') }).click();
    await form.getByText(ar('shp.err.fee')).waitFor();
    expect(calls.filter((c) => c.method === 'POST').length).toBe(before);
  });

  it('adds an area of the zone and refuses a country code that is not two letters', async () => {
    const section = page.getByRole('region', { name: ar('shp.areas.title') });
    const form = section.getByRole('form', { name: ar('shp.area.new') });
    await form.getByLabel(ar('shp.area.country')).fill('S');
    await form.getByRole('button', { name: ar('shp.area.add') }).click();
    await form.getByText(ar('shp.err.country')).waitFor();
    expect(lastCall('POST', '/shipping/zones/z1/areas')).toBeUndefined();
    await form.getByLabel(ar('shp.area.country')).fill('sa');
    await form.getByLabel(ar('shp.area.city')).fill('Jeddah');
    await form.getByRole('button', { name: ar('shp.area.add') }).click();
    await expect.poll(() => lastCall('POST', '/shipping/zones/z1/areas')?.body).toEqual({ country: 'SA', city: 'Jeddah' });
    await section.getByRole('list', { name: ar('shp.areas.title') }).getByText('SA / Jeddah').waitFor();
  });

  it('makes a pickup place with the days it is open, and refuses hours that close before they open', async () => {
    const form = page.getByRole('form', { name: ar('shp.pickup.new') });
    await form.getByLabel(ar('zones.name.ar')).fill('فرع العليا');
    await form.getByLabel(ar('zones.name.en')).fill('Olaya branch');
    await form.getByLabel(ar('shp.pickup.address')).fill('شارع العليا ١٢');
    await form.getByLabel(ar('shp.pickup.phone')).fill('+966500000009');
    const sunday = new Intl.DateTimeFormat('ar', { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2023, 0, 1)));
    await form.getByRole('checkbox', { name: sunday }).check();
    const day = form.getByRole('group', { name: sunday });
    await day.getByLabel(ar('shp.pickup.opens')).fill('18:00');
    await day.getByLabel(ar('shp.pickup.closes')).fill('09:00');
    await form.getByRole('button', { name: ar('shp.pickup.create') }).click();
    await form.getByText(ar('shp.err.hours')).waitFor();
    expect(lastCall('POST', '/shipping/pickup')).toBeUndefined();
    await day.getByLabel(ar('shp.pickup.opens')).fill('09:00');
    await day.getByLabel(ar('shp.pickup.closes')).fill('17:30');
    await form.getByRole('button', { name: ar('shp.pickup.create') }).click();
    await expect.poll(() => lastCall('POST', '/shipping/pickup')?.body).toEqual({
      nameAr: 'فرع العليا', nameEn: 'Olaya branch', address: 'شارع العليا ١٢', phone: '+966500000009', active: true, hours: [{ weekday: 0, opens: '09:00', closes: '17:30' }],
    });
    const table = page.getByRole('table', { name: ar('shp.pickup.table') });
    await table.waitFor();
    expect(await table.textContent()).toContain('فرع العليا');
    expect(await table.textContent()).toContain('09:00-17:30');
  });

  it('makes a run of windows for the pickup place and lists them, then switches one off', async () => {
    const form = page.getByRole('form', { name: ar('shp.slots.new') });
    await form.getByLabel(ar('shp.slot.kind')).selectOption('pickup');
    await form.getByLabel(ar('shp.slot.where')).selectOption({ label: 'فرع العليا' });
    await form.getByLabel(ar('shp.slot.date')).fill('2030-02-03');
    await form.getByLabel(ar('shp.slot.days')).fill('3');
    await form.getByLabel(ar('shp.slot.starts')).fill('10:00');
    await form.getByLabel(ar('shp.slot.ends')).fill('12:00');
    await form.getByLabel(ar('shp.slot.capacity')).fill('4');
    await form.getByRole('button', { name: ar('shp.slots.create') }).click();
    await expect.poll(() => lastCall('POST', '/shipping/slots')?.body).toEqual({ kind: 'pickup', locationId: 'pl1', date: '2030-02-03', days: 3, starts: '10:00', ends: '12:00', capacity: 4 });
    const table = page.getByRole('table', { name: ar('shp.slots.table') });
    await table.waitFor();
    const row = await table.locator('tbody tr').first().textContent();
    expect(row).toContain('2030-02-03');
    expect(row).toContain('10:00-12:00');
    expect(row).toContain('فرع العليا');
    expect(row).toContain('0 / 4');
    await table.getByRole('button', { name: ar('shp.slot.off') }).click();
    await expect.poll(() => lastCall('PATCH', '/shipping/slots/s1')?.body).toEqual({ active: false });
    await table.getByRole('button', { name: ar('shp.slot.on') }).waitFor();
  });

  it('refuses a window that ends before it starts and a pickup window with no place', async () => {
    const form = page.getByRole('form', { name: ar('shp.slots.new') });
    const before = calls.filter((c) => c.method === 'POST').length;
    await form.getByLabel(ar('shp.slot.where')).selectOption('');
    await form.getByLabel(ar('shp.slot.date')).fill('2030-02-03');
    await form.getByLabel(ar('shp.slot.starts')).fill('12:00');
    await form.getByLabel(ar('shp.slot.ends')).fill('10:00');
    await form.getByRole('button', { name: ar('shp.slots.create') }).click();
    await form.getByText(ar('shp.err.window')).waitFor();
    await form.getByText(ar('shp.err.location')).waitFor();
    expect(calls.filter((c) => c.method === 'POST').length).toBe(before);
  });
});

describe('SHP-15: English, left to right, a phone, and a browser that prefers dark', () => {
  it('draws the screen in English with no Arabic of the panel’s own, left to right, with no sideways scroll', async () => {
    await openPanelAt(page, rig, storeId, 'shipping', 'en');
    await page.getByRole('table', { name: en('zones.table') }).locator('tbody tr').first().getByRole('button', { name: en('zones.choose') }).click();
    await page.getByRole('region', { name: en('shp.methods.title') }).waitFor();
    await page.getByRole('table', { name: en('shp.methods.table') }).waitFor();
    await page.getByRole('table', { name: en('shp.pickup.table') }).waitFor();
    await page.getByRole('table', { name: en('shp.slots.table') }).waitFor();
    expect(await page.evaluate(() => document.documentElement.dir)).toBe('ltr');
    expect(await arabicOfItsOwn(page, /جدة|شحن سريع|فرع العليا|شارع العليا ١٢|متجر الشحن/gu)).toBeNull();
    expect(await page.getByRole('table', { name: en('shp.methods.table') }).textContent()).toContain(en('shp.kind.weight'));
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: `${SHOTS}shipping.en.png`, fullPage: true });
  });

  it('sends the same body from the English form', async () => {
    const form = page.getByRole('region', { name: en('shp.methods.title') }).getByRole('form', { name: en('shp.method.new') });
    await form.getByLabel(en('zones.name.en')).fill('Standard');
    await form.getByLabel(en('zones.fee')).fill('12.5');
    await form.getByLabel(en('zones.free')).fill('200');
    await form.getByRole('button', { name: en('shp.method.create') }).click();
    await expect.poll(() => lastCall('POST', '/shipping/zones/z1/methods')?.body).toEqual({ nameAr: '', nameEn: 'Standard', kind: 'fixed', active: true, feeMinor: '1250', freeThresholdMinor: '20000' });
  });

  it('fits a phone in both languages without scrolling sideways', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    for (const language of ['ar', 'en'] as const) {
      await openPanelAt(page, rig, storeId, 'shipping', language);
      await page.getByRole('heading', { name: t(language, 'shp.pickup.title') }).waitFor();
      expect(await page.evaluate(() => document.documentElement.dir)).toBe(language === 'ar' ? 'rtl' : 'ltr');
      await expectNoSidewaysScroll(page);
      await page.screenshot({ path: `${SHOTS}shipping.${language}.phone.png`, fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('keeps its light look when the browser asks for dark: dark text on a light page', async () => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await openPanelAt(page, rig, storeId, 'shipping');
    const table = page.getByRole('table', { name: ar('shp.pickup.table') });
    await table.waitFor();
    const css = await table.evaluate((el) => ({ text: getComputedStyle(el.querySelector('td') ?? el).color, page: getComputedStyle(document.body).backgroundColor }));
    expect(luminanceOf(css.page)).toBeGreaterThan(0.8);
    expect(luminanceOf(css.text)).toBeLessThan(0.4);
    await page.emulateMedia({ colorScheme: 'light' });
  });

  it('raised no error on the page or in the console', () => {
    expect(problems).toEqual([]);
  });
});
