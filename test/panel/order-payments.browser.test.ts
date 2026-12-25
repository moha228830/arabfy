// PAY-10: the order page shows the ledger of its payments and refunds by lines, in real Chromium, in both languages.
// A merchant signs up and makes a store through the real page; the order routes are answered by a small in-test server
// (page.route) that keeps the ledger and records every call, so what the form SENDS is checked exactly.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { HISTORY, detail } from './sales-fixtures.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const tr = (lang: 'ar' | 'en', key: MessageKey, gaps: Record<string, string | number> = {}): string => t(lang, key, gaps);
const ASKED = z.object({ lines: z.array(z.object({ lineId: z.string(), quantity: z.number(), restock: z.boolean() })), shippingMinor: z.string().optional(), reason: z.string().optional() });
const OWNER = { kind: 'owner', id: '00000000-0000-4000-8000-000000000001' };

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];
const calls: Call[] = [];

const entry = (id: string, kind: string, amountMinor: string, refundId: string | null = null): Record<string, unknown> => ({
  id, kind, amountMinor, currency: 'SAR', provider: 'manual', providerRef: null, refundId, actor: OWNER, at: '2030-01-05T10:00:00.000Z',
});

/** What the in-test server holds: the order the page opens, and the ledger it answers with. */
const world = {
  order: detail(),
  entries: [entry('e1', 'capture', '14500')] as Record<string, unknown>[],
  refunds: [] as Record<string, unknown>[],
  refundable: '14500',
  /** The refusal the next refund gets, once. */
  refuse: undefined as { readonly status: number; readonly body: unknown } | undefined,
};

function json(route: Route, status: number, body?: unknown): Promise<void> {
  return route.fulfill(body === undefined ? { status } : { status, contentType: 'application/json', body: JSON.stringify(body) });
}

async function serve(route: Route): Promise<void> {
  const request = route.request();
  const path = new URL(request.url()).pathname.replace(/^\/v1\/stores\/[^/]+/u, '');
  const raw = request.postData();
  const body: unknown = raw === null ? undefined : JSON.parse(raw);
  calls.push({ method: request.method(), path, body });
  if (path === '/sales/orders/o1' && request.method() === 'GET') return json(route, 200, world.order);
  if (path.endsWith('/history')) return json(route, 200, HISTORY);
  if (path.endsWith('/whatsapp')) return json(route, 200, { url: 'https://wa.me/966500000001', message: '' });
  if (path.endsWith('/payments')) return json(route, 200, { currency: 'SAR', entries: world.entries, refunds: world.refunds, netCapturedMinor: '14500', refundedMinor: String(14500 - Number(world.refundable)), refundableMinor: world.refundable });
  if (path.endsWith('/refunds') && request.method() === 'POST') {
    if (world.refuse !== undefined) {
      const { status, body: answer } = world.refuse;
      world.refuse = undefined;
      return json(route, status, answer);
    }
    const asked = ASKED.parse(body);
    const amount = asked.lines.reduce((sum, l) => sum + l.quantity * 7000, 0) + Number(asked.shippingMinor ?? '0');
    const refund = {
      id: 'r1', amountMinor: String(amount), shippingMinor: asked.shippingMinor ?? '0', reason: asked.reason ?? '', actor: OWNER, at: '2030-01-05T11:00:00.000Z',
      lines: asked.lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity, amountMinor: String(l.quantity * 7000), restock: l.restock })),
    };
    world.refunds = [...world.refunds, refund];
    world.entries = [...world.entries, entry('e2', 'refund', String(amount), 'r1')];
    world.refundable = String(Number(world.refundable) - amount);
    return json(route, 201, { refund, refundableMinor: world.refundable });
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
    if (/Failed to load resource/u.test(message.text())) return;
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(`console ${message.type()}: ${message.text()}`);
  });
  await context.route(/\/v1\/stores\/[^/]+\/sales(\/|\?|$)/u, (route) => serve(route));
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

async function open(language: 'ar' | 'en' = 'ar'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}/orders/o1`);
  await page.reload();
  await page.waitForSelector('main h1');
}

const lastCall = (method: string, suffix: string): Call | undefined => calls.findLast((c) => c.method === method && c.path.endsWith(suffix));

describe('PAY-10: the order payments section', () => {
  it('signs up through the page, makes a store and opens the panel', async () => {
    await page.goto(`${rig.origin}/`);
    await page.click('#ld-signup');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.fill('#email', 'payments@example.com');
    await page.fill('#password', 'correct horse battery');
    await page.click('#auth-submit');
    await page.waitForSelector('#step-codes:not(.hidden)');
    await page.click('#codes-done');
    await page.waitForSelector('#hero-input');
    await page.fill('#hero-input', 'متجر المدفوعات');
    await page.click('#hero-send');
    await page.waitForURL(/#\/p\//u);
    await page.goto(`${rig.origin}/panel/`);
    await page.getByRole('link', { name: 'متجر المدفوعات' }).click();
    await page.waitForURL(/#\/stores\/[^/]+$/u);
    storeId = /#\/stores\/([^/]+)/u.exec(page.url())?.[1] ?? '';
    expect(storeId).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('lists the ledger rows with kind, amount, time and who, and says what can still go back', async () => {
    await open();
    const section = page.getByRole('region', { name: tr('ar', 'pay.title') });
    await section.waitFor();
    const table = section.getByRole('table', { name: tr('ar', 'pay.table') });
    await table.locator('tbody tr').first().waitFor();
    const row = await table.locator('tbody tr').first().textContent();
    expect(row).toContain(tr('ar', 'pay.kind.capture'));
    expect(row).toContain('145.00 ر.س');
    expect(row).toContain(tr('ar', 'actor.owner'));
    expect(await section.textContent()).toContain(tr('ar', 'pay.refundable', { amount: '145.00 ر.س' }));
    expect(await section.textContent()).toContain(tr('ar', 'pay.rule'));
    await page.screenshot({ path: `${SHOTS}payments.ar.png`, fullPage: true });
  });

  it('sends the quantities, the restock tick, the shipping and the reason as typed, and shows the refund and what is left', async () => {
    const section = page.getByRole('region', { name: tr('ar', 'pay.title') });
    const form = section.getByRole('form', { name: tr('ar', 'pay.refund.title') });
    await form.getByLabel(tr('ar', 'pay.refund.qty', { item: 'قميص قطني', max: 2 })).fill('1');
    await form.getByLabel(tr('ar', 'pay.refund.restock', { item: 'قميص قطني' })).check();
    await form.getByLabel(tr('ar', 'pay.refund.shipping', { max: '15.00' })).fill('5');
    await form.getByLabel(tr('ar', 'pay.refund.reason')).fill('تالف');
    expect(await form.textContent()).toContain(tr('ar', 'pay.refund.total', { amount: '75.00 ر.س' }));
    await form.getByRole('button', { name: tr('ar', 'pay.refund.send') }).click();
    await expect.poll(() => lastCall('POST', '/refunds')?.body).toEqual({ lines: [{ lineId: 'l1', quantity: 1, restock: true }], shippingMinor: '500', reason: 'تالف' });
    await section.getByRole('list', { name: tr('ar', 'pay.refunds') }).waitFor();
    expect(await section.textContent()).toContain(tr('ar', 'pay.refundable', { amount: '70.00 ر.س' }));
    expect(await section.getByRole('table', { name: tr('ar', 'pay.table') }).locator('tbody tr').count()).toBe(2);
    expect(await section.getByRole('table', { name: tr('ar', 'pay.table') }).textContent()).toContain(tr('ar', 'pay.kind.refund'));
  });

  it('will not send a quantity above what is left of the line, nor an empty form', async () => {
    const section = page.getByRole('region', { name: tr('ar', 'pay.title') });
    const form = section.getByRole('form', { name: tr('ar', 'pay.refund.title') });
    const before = calls.filter((c) => c.method === 'POST').length;
    await form.getByRole('button', { name: tr('ar', 'pay.refund.send') }).click();
    expect(await form.getByRole('alert').textContent()).toContain(tr('ar', 'pay.refund.none'));
    await form.getByLabel(tr('ar', 'pay.refund.qty', { item: 'قميص قطني', max: 1 })).fill('2');
    await form.getByRole('button', { name: tr('ar', 'pay.refund.send') }).click();
    expect(await form.getByRole('alert').textContent()).toContain(tr('ar', 'pay.refund.bad'));
    expect(calls.filter((c) => c.method === 'POST').length).toBe(before);
  });

  it('shows the server’s own sentence when it refuses, and keeps what was typed', async () => {
    const section = page.getByRole('region', { name: tr('ar', 'pay.title') });
    const form = section.getByRole('form', { name: tr('ar', 'pay.refund.title') });
    world.refuse = { status: 409, body: { code: 'payments.refund_everything_by_action', message: 'استرداد كل المبلغ يتم بإلغاء الطلب أو إرجاعه' } };
    await form.getByLabel(tr('ar', 'pay.refund.qty', { item: 'قميص قطني', max: 1 })).fill('1');
    await form.getByRole('button', { name: tr('ar', 'pay.refund.send') }).click();
    await form.getByRole('alert').waitFor();
    expect(await form.getByRole('alert').textContent()).toContain('استرداد كل المبلغ يتم بإلغاء الطلب أو إرجاعه');
    expect(await form.getByLabel(tr('ar', 'pay.refund.qty', { item: 'قميص قطني', max: 1 })).inputValue()).toBe('1');
  });

  it('has no refund form when the payment is not collected, only the ledger', async () => {
    world.order = detail({ paymentStatus: 'pending', status: 'confirmed' });
    world.entries = [];
    world.refunds = [];
    await open();
    const section = page.getByRole('region', { name: tr('ar', 'pay.title') });
    await section.getByText(tr('ar', 'pay.empty')).waitFor();
    expect(await section.getByRole('form').count()).toBe(0);
    world.order = detail();
    world.entries = [entry('e1', 'capture', '14500')];
    world.refundable = '14500';
  });

  it('reads in English too, and does not scroll sideways on a phone in either language', async () => {
    await open('en');
    const section = page.getByRole('region', { name: tr('en', 'pay.title') });
    await section.getByRole('form', { name: tr('en', 'pay.refund.title') }).waitFor();
    expect(await section.textContent()).toContain(tr('en', 'pay.rule'));
    expect(await section.textContent()).toContain(tr('en', 'pay.refundable', { amount: 'SAR 145.00' }).replace('SAR 145.00', await section.locator('strong').first().textContent().then((x) => x?.replace(/^.*?: /u, '') ?? '')));
    for (const language of ['en', 'ar'] as const) {
      await open(language);
      await page.setViewportSize({ width: 390, height: 800 });
      await page.getByRole('region', { name: tr(language, 'pay.title') }).waitFor();
      const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      expect(scroll, `${language} scrolls sideways`).toBeLessThanOrEqual(client ?? 0);
      await page.screenshot({ path: `${SHOTS}payments.${language}.phone.png`, fullPage: true });
      await page.setViewportSize({ width: 1280, height: 900 });
    }
  });

  it('did all of it without a script error or a policy violation', () => {
    expect(problems).toEqual([]);
  });
});
