// APP-10 (spec 18.4): the «التطبيقات» screen. The merchant sees the apps that serve the store, installs one, types its keys into
// password fields, saves (a key is sent once and never drawn again, only «saved» and its last four characters), enables it (the
// provider checks the keys), pauses, resumes and removes it after a question. Real Chromium, right to left and English, a phone and
// a desktop, with the light and the dark scheme asked of the browser. The apps routes are answered in the test, which keeps the
// life of the app as the server does and records what the screen sends (the server's own rules are test/apps/*.test.ts).
// Run in the `browser` service.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const ar = (key: MessageKey, gaps?: Record<string, string>): string => t('ar', key, gaps);
const en = (key: MessageKey, gaps?: Record<string, string>): string => t('en', key, gaps);

const KEY = 'sk_test_AbCdEfGh12345678';
const TOKEN = 'whsec-test-token-0001';
const Stores = z.array(z.looseObject({ id: z.string() }));
const Sent = z.object({ fields: z.record(z.string(), z.string()) });

type State = 'not_installed' | 'installed' | 'configured' | 'enabled' | 'paused';
const store = { state: 'not_installed' as State, keys: {} as Record<string, string>, settings: {} as Record<string, string> };
const sent: { method: string; path: string; body: unknown }[] = [];
let refuseNext: { status: number; code: string; ar: string; en: string } | undefined;
let storeId = '';

const WORDS = (a: string, e: string) => ({ ar: a, en: e });
const FIELD = (key: string, a: string, e: string, secret: boolean, extra: Record<string, unknown> = {}) => ({
  key, label: WORDS(a, e), help: null, secret, required: true, maxLength: 120, value: secret ? null : (store.settings[key] ?? ''), isSet: secret && store.keys[key] !== undefined, hint: secret && store.keys[key] !== undefined ? store.keys[key]?.slice(-4) ?? null : null, ...extra,
});

function moyasarView(): Record<string, unknown> {
  return {
    id: 'moyasar', kind: 'payment', name: WORDS('ميسر', 'Moyasar'), description: WORDS('بوابة دفع سعودية بالبطاقات: يذهب المال مباشرة إلى حسابك عند ميسر.', 'A Saudi card gateway: the money goes straight to your own Moyasar account.'),
    countries: ['SA'], currencies: ['SAR'], state: store.state, installable: true, events: ['payment_paid'],
    notifyUrl: `https://arabfy.test/v1/apps/${storeId}/moyasar/notify`,
    fields: store.state === 'not_installed' ? [] : [FIELD('secret_key', 'المفتاح السري', 'Secret key', true), FIELD('webhook_secret', 'رمز الإشعارات', 'Webhook token', true)],
  };
}
const LOCKED = {
  id: 'notifier', kind: 'notifications', name: WORDS('مرسال', 'Mersal'), description: WORDS('إشعارات للعملاء بالرسائل النصية.', 'Text-message notifications for customers.'),
  countries: ['SA'], currencies: ['SAR'], state: 'not_installed', installable: false, events: [], notifyUrl: '', fields: [],
};

const json = (route: Route, status: number, body: unknown): Promise<void> => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function serve(route: Route): Promise<void> {
  const request = route.request();
  const path = new URL(request.url()).pathname.replace(/^\/v1\/stores\/[^/]+\/apps/u, '');
  const body: unknown = request.postData() === null ? undefined : JSON.parse(request.postData() ?? 'null');
  if (request.method() !== 'GET') sent.push({ method: request.method(), path, body });
  if (request.method() === 'GET' && path === '') return json(route, 200, { apps: [moyasarView(), LOCKED] });
  const refused = refuseNext;
  if (refused !== undefined && request.method() !== 'GET') {
    refuseNext = undefined;
    const lang = request.headers()['accept-language']?.startsWith('en') === true ? 'en' : 'ar';
    return json(route, refused.status, { code: refused.code, message: refused[lang] });
  }
  if (path === '/moyasar/install') store.state = 'installed';
  else if (path === '/moyasar/settings') {
    for (const [key, value] of Object.entries(Sent.parse(body).fields)) store.keys[key] = value;
    if (store.keys['secret_key'] !== undefined && store.keys['webhook_secret'] !== undefined && store.state === 'installed') store.state = 'configured';
  } else if (path === '/moyasar/enable') store.state = 'enabled';
  else if (path === '/moyasar/pause') store.state = 'paused';
  else if (path === '/moyasar/resume') store.state = 'enabled';
  else if (path === '/moyasar' && request.method() === 'DELETE') {
    store.state = 'not_installed';
    store.keys = {};
  }
  return json(route, 200, moyasarView());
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
  await context.route(/\/v1\/stores\/[^/]+\/apps(\/|\?|$)/u, (route) => serve(route));
  await context.route(/\/v1\/stores$/u, async (route) => {
    const real = await route.fetch();
    return json(route, 200, Stores.parse(await real.json()).map((s) => ({ ...s, status: 'active', paused: false })));
  });
});
afterAll(async () => {
  await browser.close();
  await rig.close();
});

const card = (): ReturnType<Page['locator']> => page.locator('section[data-app="moyasar"]');
const button = (name: string): ReturnType<Page['getByRole']> => card().getByRole('button', { name, exact: true });

describe('APP-10: the apps screen', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'apps@example.com', 'متجر التطبيقات');
  });

  it('lists the app with its state, and one the plan does not allow with the reason and no install button', async () => {
    await openPanelAt(page, rig, storeId, 'apps');
    await card().waitFor();
    expect(await card().locator('h2').textContent()).toBe('ميسر');
    expect(await card().locator('.pill').textContent()).toBe(ar('apps.state.not_installed'));
    expect(await button(ar('apps.install')).count()).toBe(1);
    const locked = page.locator('section[data-app="notifier"]');
    await locked.getByText(ar('apps.locked')).waitFor();
    expect(await locked.getByRole('button').count()).toBe(0);
    expect(await page.locator('nav a', { hasText: ar('nav.apps') }).count()).toBeGreaterThan(0);
    await page.screenshot({ path: `${SHOTS}app10-list.ar.png`, fullPage: true });
  });

  it('installs it, then shows the settings with the keys as password fields that hold nothing', async () => {
    await button(ar('apps.install')).click();
    await page.getByText(ar('apps.installed')).waitFor();
    await card().locator('.pill', { hasText: ar('apps.state.installed') }).waitFor();
    const secret = card().getByLabel('المفتاح السري');
    expect(await secret.getAttribute('type')).toBe('password');
    expect(await secret.inputValue()).toBe('');
    expect(await secret.getAttribute('placeholder')).toBe(ar('apps.field.unset'));
    expect(await card().getByLabel('رمز الإشعارات').getAttribute('type')).toBe('password');
    expect(await card().getByLabel(ar('apps.notify.title')).inputValue()).toBe(`https://arabfy.test/v1/apps/${storeId}/moyasar/notify`);
    expect(await button(ar('apps.enable')).count()).toBe(0);
  });

  it('saves the keys once; afterwards the screen draws only that they are kept and how they end, and never the key', async () => {
    await page.getByRole('form', { name: new RegExp(ar('apps.settings')) }).getByLabel('المفتاح السري').fill(KEY);
    await card().getByLabel('رمز الإشعارات').fill(TOKEN);
    await button(ar('apps.save')).click();
    await page.getByText(ar('apps.saved')).waitFor();
    expect(sent.at(-1)).toEqual({ method: 'PUT', path: '/moyasar/settings', body: { fields: { secret_key: KEY, webhook_secret: TOKEN } } });
    await card().locator('.pill', { hasText: ar('apps.state.configured') }).waitFor();
    const secret = card().getByLabel('المفتاح السري');
    expect(await secret.inputValue()).toBe('');
    expect(await secret.getAttribute('placeholder')).toBe(ar('apps.field.setHint', { hint: KEY.slice(-4) }));
    const everything = await page.evaluate(() => `${document.body.innerHTML} ${[...document.querySelectorAll('input')].map((i) => `${i.value} ${i.placeholder}`).join(' ')}`);
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain(TOKEN);
  });

  it('does not send a key again when only nothing was typed, and says so', async () => {
    const before = sent.length;
    await button(ar('apps.save')).click();
    await page.getByText(ar('apps.nothingTyped')).waitFor();
    expect(sent.length).toBe(before);
  });

  it('shows the provider’s refusal of the keys in the language of the screen and stays configured, then enables', async () => {
    refuseNext = { status: 422, code: 'apps.keys_rejected', ar: 'رفض المزوّد هذه المفاتيح، راجعها في لوحة المزوّد', en: 'The provider rejected these keys, check them in the provider dashboard' };
    await button(ar('apps.enable')).click();
    await card().getByText('رفض المزوّد هذه المفاتيح، راجعها في لوحة المزوّد').waitFor();
    await card().locator('.pill', { hasText: ar('apps.state.configured') }).waitFor();
    await button(ar('apps.enable')).click();
    await page.getByText(ar('apps.enabled')).waitFor();
    await card().locator('.pill.live', { hasText: ar('apps.state.enabled') }).waitFor();
    // An enabled app cannot be removed: pause it first.
    expect(await button(ar('apps.remove')).count()).toBe(0);
    expect(await button(ar('apps.pause')).count()).toBe(1);
  });

  it('pauses, tells what a paused app still does, resumes, pauses again, and refuses removal while work is open', async () => {
    await button(ar('apps.pause')).click();
    await card().locator('.pill.warn', { hasText: ar('apps.state.paused') }).waitFor();
    await card().getByText(ar('apps.pausedNote')).waitFor();
    await button(ar('apps.resume')).click();
    await card().locator('.pill.live').waitFor();
    await button(ar('apps.pause')).click();
    await card().locator('.pill.warn').waitFor();
    refuseNext = { status: 409, code: 'apps.has_open_work', ar: 'لا يمكن حذف التطبيق ما دام له دفع معلّق أو استرداد لم يصل المزوّد، انتظر انتهاءها', en: 'The app cannot be removed while it has a pending payment or a refund the provider has not received, wait for them to finish' };
    await button(ar('apps.remove')).click();
    await page.getByRole('alertdialog').getByRole('button', { name: ar('apps.remove') }).click();
    await card().getByRole('alert').getByText('لا يمكن حذف التطبيق ما دام له دفع معلّق', { exact: false }).waitFor();
    expect(await card().locator('.pill').textContent()).toBe(ar('apps.state.paused'));
  });

  it('asks before removing, does nothing on «cancel», and removes after «yes»', async () => {
    const before = sent.length;
    await button(ar('apps.remove')).click();
    await page.getByRole('alertdialog').getByText(ar('apps.removeAsk')).waitFor();
    await page.getByRole('alertdialog').getByRole('button', { name: ar('confirm.no') }).click();
    expect(sent.length).toBe(before);
    await button(ar('apps.remove')).click();
    await page.getByRole('alertdialog').getByRole('button', { name: ar('apps.remove') }).click();
    await page.getByText(ar('apps.removed')).waitFor();
    await card().locator('.pill', { hasText: ar('apps.state.not_installed') }).waitFor();
    expect(sent.at(-1)).toMatchObject({ method: 'DELETE', path: '/moyasar' });
  });

  it('draws in English with no Arabic of the panel’s own, left to right, in light and dark, at 375 and 1280, without scrolling sideways', async () => {
    store.state = 'configured';
    store.keys = { secret_key: KEY, webhook_secret: TOKEN };
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const width of [375, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await openPanelAt(page, rig, storeId, 'apps', 'en');
        await card().waitFor();
        await expectNoSidewaysScroll(page);
        expect(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir])).toEqual(['en', 'ltr']);
        expect(await arabicOfItsOwn(page, /متجر التطبيقات/gu), `${scheme} ${String(width)}`).toBeNull();
        expect(await card().locator('h2').textContent()).toBe('Moyasar');
        expect(await card().getByLabel('Secret key').getAttribute('placeholder')).toBe(en('apps.field.setHint', { hint: KEY.slice(-4) }));
        // Readable: the text is not the colour of the card behind it.
        const [ink, ground] = await card().evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
        expect(ink).not.toBe(ground);
        if (width === 375) await page.screenshot({ path: `${SHOTS}app10-settings.en.375.${scheme}.png`, fullPage: true });
      }
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('draws right to left in Arabic at 375 without scrolling sideways', async () => {
    await page.setViewportSize({ width: 375, height: 900 });
    await openPanelAt(page, rig, storeId, 'apps', 'ar');
    await card().waitFor();
    await expectNoSidewaysScroll(page);
    expect(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir])).toEqual(['ar', 'rtl']);
    await page.screenshot({ path: `${SHOTS}app10-settings.ar.375.png`, fullPage: true });
  });

  it('left no error on the console', () => {
    expect(problems).toEqual([]);
  });
});
