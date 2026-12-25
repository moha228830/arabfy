// PAY-16 (spec 18.4): the payment screen shows which gateway takes the card for the store and links to the apps screen to install or
// change it. With no gateway the card is off, cannot be switched on, and says what it waits for; once a gateway is enabled the card
// can be switched on and saved. Real Chromium, right to left and English. The routes are answered in the test, which records what the
// screen sends (the server's rules are test/payments/gateway-availability.test.ts). Run in the `browser` service.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { METHODS, ORDER_SETTINGS } from './sales-fixtures.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const ar = (key: MessageKey, gaps?: Record<string, string>): string => t('ar', key, gaps);
const en = (key: MessageKey, gaps?: Record<string, string>): string => t('en', key, gaps);

const Stores = z.array(z.looseObject({ id: z.string() }));
const Sent = z.object({ methods: z.array(z.object({ method: z.string(), enabled: z.boolean() })) });

let gateway: 'none' | 'installed' | 'enabled' | 'paused' = 'none';
let cardOn = false;
const puts: z.infer<typeof Sent>[] = [];
let storeId = '';

const json = (route: Route, status: number, body: unknown): Promise<void> => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const appView = () => ({
  id: 'moyasar', kind: 'payment', name: { ar: 'ميسر', en: 'Moyasar' }, description: { ar: 'بوابة', en: 'Gateway' }, countries: ['SA'], currencies: ['SAR'],
  state: gateway === 'none' ? 'not_installed' : gateway, installable: true, fields: [], notifyUrl: '', events: [],
});

const methods = () => ({
  methods: METHODS.methods.map((m) => (m.method === 'card' ? { ...m, needsGateway: gateway !== 'enabled', enabled: cardOn } : m)),
});

async function serve(route: Route): Promise<void> {
  const request = route.request();
  const path = new URL(request.url()).pathname.replace(/^\/v1\/stores\/[^/]+/u, '');
  if (path === '/apps') return json(route, 200, { apps: [appView()] });
  if (path === '/payment-methods' && request.method() === 'PUT') {
    const sent = Sent.parse(JSON.parse(request.postData() ?? '{}'));
    puts.push(sent);
    cardOn = sent.methods.find((m) => m.method === 'card')?.enabled ?? cardOn;
    return json(route, 200, methods());
  }
  if (path === '/payment-methods') return json(route, 200, methods());
  if (path === '/sales/settings') return json(route, 200, ORDER_SETTINGS);
  return json(route, 404, { code: 'not_found', message: path });
}

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
const problems: string[] = [];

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
  await context.route(/\/v1\/stores\/[^/]+\/(sales|payment-methods|apps)(\/|\?|$)/u, (route) => serve(route));
  await context.route(/\/v1\/stores$/u, async (route) => {
    const real = await route.fetch();
    return json(route, 200, Stores.parse(await real.json()).map((s) => ({ ...s, status: 'active', paused: false })));
  });
});
afterAll(async () => {
  await browser.close();
  await rig.close();
});

const gatewayCard = (): ReturnType<Page['locator']> => page.locator('section[data-gateway]');
const cardMethod = (): ReturnType<Page['locator']> => page.locator('fieldset[data-method="card"]');

describe('PAY-16: the card and its gateway on the payment screen', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'gateway@example.com', 'متجر البوابة');
  });

  it('says no gateway is installed, links to the apps screen, and keeps the card off and locked with its reason', async () => {
    await openPanelAt(page, rig, storeId, 'payment');
    await gatewayCard().waitFor();
    expect(await gatewayCard().getAttribute('data-gateway')).toBe('none');
    await gatewayCard().getByText(ar('pmethods.gateway.none')).waitFor();
    const link = gatewayCard().getByRole('link', { name: ar('pmethods.gateway.open') });
    expect(await link.getAttribute('href')).toBe(`#/stores/${storeId}/apps`);
    expect(await cardMethod().getByRole('checkbox').isDisabled()).toBe(true);
    await cardMethod().getByText(ar('pmethods.card.note')).waitFor();
    await page.screenshot({ path: `${SHOTS}pay16-none.ar.png`, fullPage: true });
    await link.click();
    await page.waitForURL(/#\/stores\/[^/]+\/apps$/u);
  });

  it('names the installed gateway and its state while it is not enabled, and the card is still locked', async () => {
    for (const state of ['installed', 'paused'] as const) {
      gateway = state;
      await openPanelAt(page, rig, storeId, 'payment');
      await gatewayCard().getByText(ar('pmethods.gateway.is', { name: 'ميسر', state: ar(`apps.state.${state}`) })).waitFor();
      expect(await cardMethod().getByRole('checkbox').isDisabled(), state).toBe(true);
    }
  });

  it('lets the card be switched on and saved once the gateway is enabled', async () => {
    gateway = 'enabled';
    await openPanelAt(page, rig, storeId, 'payment');
    await gatewayCard().getByText(ar('pmethods.gateway.is', { name: 'ميسر', state: ar('apps.state.enabled') })).waitFor();
    const box = cardMethod().getByRole('checkbox');
    expect(await box.isDisabled()).toBe(false);
    expect(await cardMethod().getByText(ar('pmethods.card.note')).count()).toBe(0);
    await box.check();
    await page.getByRole('form', { name: ar('pmethods.title') }).getByRole('button', { name: ar('pmethods.save') }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0]?.methods.find((m) => m.method === 'card')).toEqual({ method: 'card', enabled: true });
    await page.getByText(ar('pmethods.saved')).waitFor();
    await page.screenshot({ path: `${SHOTS}pay16-enabled.ar.png`, fullPage: true });
  });

  it('draws in English with no Arabic of the panel’s own, and without scrolling sideways at 375 and 1280', async () => {
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await openPanelAt(page, rig, storeId, 'payment', 'en');
      await gatewayCard().getByText(en('pmethods.gateway.is', { name: 'Moyasar', state: en('apps.state.enabled') })).waitFor();
      await expectNoSidewaysScroll(page);
      expect(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir])).toEqual(['en', 'ltr']);
      expect(await arabicOfItsOwn(page, /متجر البوابة|حوّل المبلغ إلى الحساب/gu), `at ${String(width)}`).toBeNull();
      if (width === 375) await page.screenshot({ path: `${SHOTS}pay16-enabled.en.375.png`, fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('left no error on the console', () => {
    expect(problems).toEqual([]);
  });
});
