// PAY-9 (the payment methods half): the payment screen sets the methods of the store: a switch for each, the smallest and the
// largest order total it is offered for, and the cash-on-delivery fee. The card waits for a payment gateway and cannot be
// switched on. Real Chromium, right to left and English, a phone and a desktop. The methods route is answered in the
// test, which records what the screen sends (the server's own rules are test/payments/store-methods.test.ts).
// Another file half of PAY-9, the order page, joins this file. Run in the `browser` service.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { METHODS, ORDER_SETTINGS, type MethodsAnswer } from './sales-fixtures.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const ar = (key: MessageKey): string => t('ar', key);
const en = (key: MessageKey): string => t('en', key);

const Sent = z.object({
  methods: z.array(z.object({ method: z.string(), enabled: z.boolean(), minTotalMinor: z.string().nullable(), maxTotalMinor: z.string().nullable(), feeMinor: z.string() })),
});
type Sent = z.infer<typeof Sent>;
const Stores = z.array(z.looseObject({ id: z.string() }));

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
let stored: MethodsAnswer = METHODS;
const puts: Sent[] = [];
const problems: string[] = [];

const json = (route: Route, status: number, body: unknown): Promise<void> => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function serve(route: Route): Promise<void> {
  const request = route.request();
  const path = new URL(request.url()).pathname.replace(/^\/v1\/stores\/[^/]+/u, '');
  if (path === '/payment-methods' && request.method() === 'PUT') {
    const sent = Sent.parse(JSON.parse(request.postData() ?? '{}'));
    puts.push(sent);
    stored = {
      methods: stored.methods.map((m) => {
        const row = sent.methods.find((s) => s.method === m.method);
        return row === undefined ? m : { ...m, ...row, version: m.version + 1 };
      }),
    };
    return json(route, 200, stored);
  }
  if (path === '/payment-methods') return json(route, 200, stored);
  if (path === '/sales/settings') return json(route, 200, ORDER_SETTINGS);
  return json(route, 404, { code: 'not_found', message: path });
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
  await context.route(/\/v1\/stores\/[^/]+\/(sales|payment-methods)(\/|\?|$)/u, (route) => serve(route));
  await context.route(/\/v1\/stores$/u, async (route) => {
    const real = await route.fetch();
    return json(route, 200, Stores.parse(await real.json()).map((s) => ({ ...s, status: 'active', paused: false })));
  });
});
afterAll(async () => {
  await browser.close();
  await rig.close();
});

const form = (): ReturnType<Page['getByRole']> => page.getByRole('form', { name: ar('pmethods.title') });
const card = (method: string): ReturnType<Page['locator']> => page.locator(`fieldset[data-method="${method}"]`);

describe('PAY-9: the payment methods screen', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'methods@example.com', 'متجر الطرق');
  });

  it('lists the three methods with a switch each, the two cash ones on, and limits and a fee only where they belong', async () => {
    await openPanelAt(page, rig, storeId, 'payment');
    await form().waitFor();
    expect(await page.locator('fieldset[data-method] legend').allTextContents()).toEqual([ar('pmethod.cod'), ar('pmethod.manual'), ar('pmethod.card')]);
    expect(await card('cod').getByRole('checkbox', { name: ar('pmethods.enabled') }).isChecked()).toBe(true);
    expect(await card('manual').getByRole('checkbox', { name: ar('pmethods.enabled') }).isChecked()).toBe(true);
    expect(await card('cod').getByLabel(ar('pmethods.fee')).count()).toBe(1);
    expect(await card('manual').getByLabel(ar('pmethods.fee')).count()).toBe(0);
    for (const method of ['cod', 'manual']) {
      expect(await card(method).getByLabel(ar('pmethods.min')).count(), method).toBe(1);
      expect(await card(method).getByLabel(ar('pmethods.max')).count(), method).toBe(1);
    }
    await page.screenshot({ path: `${SHOTS}pay9-methods.ar.png`, fullPage: true });
  });

  it('shows the card as needing a payment gateway, off and not to be switched on, with nothing to set', async () => {
    const box = card('card').getByRole('checkbox', { name: ar('pmethods.enabled') });
    expect(await box.isChecked()).toBe(false);
    expect(await box.isDisabled()).toBe(true);
    await card('card').getByText(ar('pmethods.card.note')).waitFor();
    expect(ar('pmethods.card.note')).toBe('يتطلب بوابة دفع (قريبًا)');
    expect(await card('card').getByRole('textbox').count()).toBe(0);
  });

  it('refuses a smallest total above the largest, and an amount that is not one, in the screen\'s own words, without asking the server', async () => {
    await card('cod').getByLabel(ar('pmethods.min')).fill('500');
    await card('cod').getByLabel(ar('pmethods.max')).fill('50');
    await card('manual').getByLabel(ar('pmethods.min')).fill('abc');
    await form().getByRole('button', { name: ar('pmethods.save') }).click();
    await card('cod').getByText(ar('pmethods.err.range')).waitFor();
    await card('manual').getByText(ar('pmethods.err.amount')).waitFor();
    expect(puts).toEqual([]);
  });

  it('saves the switches, the limits and the fee in the store\'s smallest unit, and leaves the card out', async () => {
    await card('cod').getByLabel(ar('pmethods.min')).fill('50');
    await card('cod').getByLabel(ar('pmethods.max')).fill('1000');
    await card('cod').getByLabel(ar('pmethods.fee')).fill('7.5');
    await card('manual').getByLabel(ar('pmethods.min')).fill('');
    await card('manual').getByRole('checkbox', { name: ar('pmethods.enabled') }).uncheck();
    await form().getByRole('button', { name: ar('pmethods.save') }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0]).toEqual({
      methods: [
        { method: 'cod', enabled: true, minTotalMinor: '5000', maxTotalMinor: '100000', feeMinor: '750' },
        { method: 'manual', enabled: false, minTotalMinor: null, maxTotalMinor: null, feeMinor: '0' },
      ],
    });
    await page.getByText(ar('pmethods.saved')).waitFor();
  });

  it('shows what was saved again after a reload', async () => {
    await openPanelAt(page, rig, storeId, 'payment');
    await form().waitFor();
    expect(await card('cod').getByLabel(ar('pmethods.min')).inputValue()).toBe('50.00');
    expect(await card('cod').getByLabel(ar('pmethods.max')).inputValue()).toBe('1000.00');
    expect(await card('cod').getByLabel(ar('pmethods.fee')).inputValue()).toBe('7.50');
    expect(await card('manual').getByRole('checkbox', { name: ar('pmethods.enabled') }).isChecked()).toBe(false);
  });

  it('draws in English with no Arabic of the panel\'s own, and without scrolling sideways at 375 and 1280', async () => {
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await openPanelAt(page, rig, storeId, 'payment', 'en');
      await page.getByRole('form', { name: en('pmethods.title') }).waitFor();
      await expectNoSidewaysScroll(page);
      expect(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir])).toEqual(['en', 'ltr']);
      expect(await arabicOfItsOwn(page, /متجر الطرق|حوّل المبلغ إلى الحساب/gu), `at ${String(width)}`).toBeNull();
      await card('card').getByText(en('pmethods.card.note')).waitFor();
      if (width === 375) await page.screenshot({ path: `${SHOTS}pay9-methods.en.375.png`, fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('left no error on the console', () => {
    expect(problems).toEqual([]);
  });
});
