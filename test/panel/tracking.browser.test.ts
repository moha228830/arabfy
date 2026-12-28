// The panel's «البكسلات وواتساب» screen, and the customer's confirmation on the orders screens (spec 18.16), against the real
// program with Meta replaced by the fake: real Chromium, Arabic (right to left) and English. Run in the `browser` service.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { ACCESS_TOKEN, APP_SECRET, PHONE_ID, WABA_ID } from '../marketing/graph.ts';
import { bootPixels, merchantOf, placeOrder, type Program, type Shop } from '../pixels/program.ts';
import { expectNoSidewaysScroll } from './m18-kit.ts';
import { buildPanel } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const ar = (key: MessageKey): string => t('ar', key);
const en = (key: MessageKey): string => t('en', key);

let program: Program;
let shop: Shop;
let browser: Browser;
let page: Page;
let orderId = '';
let token = '';
const problems: string[] = [];

beforeAll(async () => {
  await buildPanel();
  ({ program } = await bootPixels());
  shop = await program.shop();
  const call = await merchantOf(program, shop);
  for (const [method, path, body] of [
    ['POST', '/apps/whatsapp/install', undefined],
    ['PUT', '/apps/whatsapp/settings', { fields: { phone_number_id: PHONE_ID, business_account_id: WABA_ID, access_token: ACCESS_TOKEN, app_secret: APP_SECRET } }],
    ['POST', '/apps/whatsapp/enable', undefined],
    ['PUT', '/marketing/confirmation-settings', { mode: 'all', riskThreshold: 60, autoConfirm: true, autoCancel: false, noReplyHours: 24 }],
  ] as const) {
    const answer = await call(method, path, body);
    expect(answer.status, `${method} ${path} ${answer.body}`).toBeLessThan(300);
  }
  const placed = await placeOrder(program, shop);
  orderId = (await program.td.admin.query<{ id: string }>('SELECT id FROM orders WHERE tracking_token = $1', [placed.token])).rows[0]?.id ?? '';
  // The question goes out from the background jobs.
  await vi.waitFor(async () => expect((await program.td.admin.query<{ state: string }>('SELECT state FROM order_confirmations WHERE order_id = $1', [orderId])).rows[0]?.state).toBe('requested'), { timeout: 30_000, interval: 100 });
  token = (await program.services.identity.login({ email: shop.email, password: 'correct horse battery', ip: '10.9.9.7' })).sessionToken;
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (error) => problems.push(error.message));
  await mkdir(SHOTS, { recursive: true });
}, 300_000);
afterAll(async () => {
  await browser.close();
  await program.stop();
});

async function open(path: string, language: 'ar' | 'en'): Promise<void> {
  const origin = `http://${program.domains.platform}:${String(program.appPort)}`;
  await page.goto(`${origin}/panel/`);
  await page.evaluate(([session, lang]) => {
    localStorage.setItem('nobel.session', session ?? '');
    localStorage.setItem('nobel.uiLanguage', lang ?? 'ar');
  }, [token, language]);
  await page.goto(`${origin}/panel/#/stores/${shop.storeId}/${path}`);
  await page.reload();
  await page.waitForSelector('main h1');
}

describe('PXL-11 and WAP-6: the pixels and WhatsApp screen', () => {
  it('shows the cookie notice switch, the webhook address, the verify token and the templates, in both languages', async () => {
    await open('tracking', 'ar');
    expect(await page.locator('main h1').innerText()).toBe(ar('tracking.title'));
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
    const wa = page.getByRole('region', { name: ar('wa.title') });
    await wa.getByText(`/v1/apps/${shop.storeId}/whatsapp/notify`).waitFor();
    expect(await wa.locator('dd code').nth(1).innerText()).toMatch(/^[0-9a-f]{32}$/u);
    expect(await wa.getByText('arabfy_order_confirm').count()).toBe(1);
    await expectNoSidewaysScroll(page);
    const box = page.getByLabel(ar('tracking.consent.label'));
    expect(await box.isChecked()).toBe(false);
    // The switch follows the server: it is drawn checked once the save answered.
    await box.click();
    await expect.poll(() => box.isChecked()).toBe(true);
    await expect.poll(async () => (await program.td.admin.query<{ cookie_banner: boolean }>('SELECT cookie_banner FROM pixel_settings WHERE store_id = $1', [shop.storeId])).rows[0]?.cookie_banner).toBe(true);
    await page.screenshot({ path: `${SHOTS}tracking-ar.png`, fullPage: true });

    await open('tracking', 'en');
    expect(await page.locator('main h1').innerText()).toBe(en('tracking.title'));
    expect(await page.locator('html').getAttribute('dir')).toBe('ltr');
    expect(await page.getByLabel(en('tracking.consent.label')).isChecked()).toBe(true);
    await page.getByRole('region', { name: en('wa.title') }).getByText('Shall we confirm it?', { exact: false }).waitFor();
    await page.screenshot({ path: `${SHOTS}tracking-en.png`, fullPage: true });
  });

  it('saves who is asked to confirm', async () => {
    await open('tracking', 'ar');
    const form = page.getByRole('form', { name: ar('codc.title') });
    await form.getByLabel(ar('codc.mode')).selectOption('risk');
    await form.getByLabel(ar('codc.threshold')).fill('70');
    await form.getByRole('button', { name: ar('tracking.save') }).click();
    await expect.poll(async () => (await program.td.admin.query<{ mode: string; risk_threshold: number }>('SELECT mode, risk_threshold FROM confirmation_settings WHERE store_id = $1', [shop.storeId])).rows[0]).toEqual({ mode: 'risk', risk_threshold: 70 });
    expect(problems).toEqual([]);
  });
});

describe('COD-9: the confirmation on the orders screens', () => {
  it('filters the orders by the customer’s answer and shows the state and the resend on the order, in both languages', async () => {
    for (const [language, words] of [['ar', ar], ['en', en]] as const) {
      await open('orders', language);
      await page.getByLabel(words('codc.filter')).selectOption('requested');
      const table = page.getByRole('table', { name: words('codc.table') });
      await table.getByRole('cell', { name: words('codc.state.requested') }).waitFor();
      await page.getByLabel(words('codc.filter')).selectOption('declined');
      await page.getByText(words('codc.empty')).waitFor();
      await page.getByLabel(words('codc.filter')).selectOption('');
      await page.getByRole('table', { name: words('orders.table') }).waitFor();

      await open(`orders/${orderId}`, language);
      const card = page.getByRole('region', { name: words('codc.card') });
      await card.getByText(words('codc.state.requested')).waitFor();
      expect(await card.getByRole('button', { name: words('codc.resend') }).count()).toBe(1);
      await expectNoSidewaysScroll(page);
      await page.screenshot({ path: `${SHOTS}order-confirmation-${language}.png`, fullPage: true });
    }
    // Asked a moment ago: the resend says to wait, in the interface's language.
    await page.getByRole('button', { name: en('codc.resend') }).click();
    await page.locator('[role="alert"]').first().waitFor();
    expect(problems).toEqual([]);
  });
});
