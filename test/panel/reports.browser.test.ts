// RPT-16, RPT-17, RPT-18 (spec 18.10) in real Chromium: the reports hub, a report with its date range (table and chart, the period
// before), the tax report, and an export from «قيد التجهيز» to the download link. Arabic and English. The server's answers are
// given by the test, so what the screens SEND is checked exactly.
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { json, type Call } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const ar = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('ar', key, gaps);
const en = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('en', key, gaps);

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];
const calls: Call[] = [];
let looks = 0;

const money = (key: string) => ({ key, type: 'money' });
const count = (key: string) => ({ key, type: 'number' });
const SALES = {
  kind: 'sales', currency: 'SAR', timeZone: 'Asia/Riyadh', from: '2030-04-01', to: '2030-04-02', by: 'day', chart: 'net',
  columns: [{ key: 'period', type: 'date' }, count('orders'), money('gross'), money('net')],
  rows: [{ period: '2030-04-01', orders: '2', gross: '30000', net: '28000' }, { period: '2030-04-02', orders: '1', gross: '5000', net: '-1000' }],
  totals: { orders: '3', gross: '35000', net: '27000' },
  previous: { orders: '1', gross: '1000', net: '1000' },
};
const TAX = {
  kind: 'tax', currency: 'SAR', timeZone: 'Asia/Riyadh', from: '2030-04-01', to: '2030-04-30', by: 'day', chart: 'net_vat',
  columns: [{ key: 'period', type: 'date' }, { key: 'rate', type: 'text' }, money('taxable'), money('vat'), money('credit_taxable'), money('credit_vat'), money('net_taxable'), money('net_vat')],
  rows: [{ period: '2030-04', rate: '15', taxable: '21000', vat: '3150', credit_taxable: '10000', credit_vat: '1500', net_taxable: '11000', net_vat: '1650' }],
  totals: null, previous: null,
};
const CSV = '﻿period,orders\r\n2030-04-01,2\r\n';

const job = (status: string) => ({ id: 'e1', status, filename: 'sales-2030-04-30.csv', downloadPath: status === 'ready' ? '/v1/report-exports/s/e1/file?expires=1&signature=a' : null });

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
  await context.route(/\/v1\/(stores\/[^/]+\/report(s|-exports)|report-exports)\//u, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const raw = request.postData();
    const call: Call = { method: request.method(), path: url.pathname.replace(/^\/v1\/stores\/[^/]+/u, ''), query: url.search, body: raw === null ? undefined : (JSON.parse(raw) as unknown) };
    calls.push(call);
    if (call.path === '/reports/sales') return json(route, 200, SALES);
    if (call.path === '/reports/tax') return json(route, 200, TAX);
    if (call.path === '/report-exports/sales' && call.method === 'POST') {
      looks = 0;
      return json(route, 202, { export: job('queued') });
    }
    if (call.path === '/report-exports/sales') {
      looks += 1;
      return json(route, 200, { export: job(looks < 2 ? 'running' : 'ready') });
    }
    if (url.pathname.startsWith('/v1/report-exports/')) return route.fulfill({ status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="sales-2030-04-30.csv"' }, body: CSV });
    return json(route, 404, { code: 'not_found', message: call.path });
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

describe('RPT-16: the reports hub and a report', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'reports@example.com', 'متجر التقارير');
  });

  it('lists every report, in Arabic and English, from the navigation', async () => {
    await openPanelAt(page, rig, storeId, 'reports');
    expect(await page.locator('main h1').innerText()).toBe(ar('reports.title'));
    expect(await page.locator('[data-report]').count()).toBe(12);
    expect(await page.locator('[data-report="traffic"] a').innerText()).toBe(ar('traffic.title'));
    expect(await page.locator('.nav a[aria-current="page"]').innerText()).toBe(ar('nav.reports'));
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
    await expectNoSidewaysScroll(page);
    await openPanelAt(page, rig, storeId, 'reports', 'en');
    expect(await page.locator('main h1').innerText()).toBe(en('reports.title'));
    expect(await arabicOfItsOwn(page, /متجر التقارير/gu)).toBeNull();
    await page.getByRole('link', { name: en('reports.kind.sales') }).click();
    await page.waitForURL(/\/reports\/sales$/u);
  });

  it('draws the numbers in a table and the same numbers as a chart, with the period before', async () => {
    await openPanelAt(page, rig, storeId, 'reports/sales', 'en');
    const table = page.getByRole('table', { name: en('reports.table') });
    await table.waitFor();
    expect(await table.locator('tbody tr').count()).toBe(2);
    expect(await table.locator('tbody tr').first().locator('td[data-col="gross"]').innerText()).toContain('300');
    expect(await table.locator('tr[data-summary="total"] td[data-col="orders"]').innerText()).toBe('3');
    expect(await table.locator('tr[data-summary="previous"] td[data-col="orders"]').innerText()).toBe('1');
    const bars = page.locator('svg.report-chart rect');
    expect(await bars.count()).toBe(2);
    const net = await table.locator('tbody tr td[data-col="net"]').allInnerTexts();
    const titles = await page.locator('svg.report-chart rect title').allTextContents();
    expect(titles).toEqual([`2030-04-01: ${net[0] ?? ''}`, `2030-04-02: ${net[1] ?? ''}`]);
    await expectNoSidewaysScroll(page);
  });

  it('asks again with the chosen range and grouping', async () => {
    await openPanelAt(page, rig, storeId, 'reports/sales');
    await page.getByRole('table').waitFor();
    calls.length = 0;
    await page.getByLabel(ar('reports.from'), { exact: true }).fill('2030-03-01');
    await page.getByLabel(ar('reports.to'), { exact: true }).fill('2030-03-31');
    await page.getByLabel(ar('reports.by'), { exact: true }).selectOption('week');
    await page.getByRole('button', { name: ar('reports.apply') }).click();
    await expect.poll(() => calls.find((c) => c.path === '/reports/sales')?.query ?? '').toContain('from=2030-03-01');
    const sent = new URLSearchParams(calls.find((c) => c.path === '/reports/sales')?.query ?? '');
    expect([sent.get('to'), sent.get('by'), sent.get('lang')]).toEqual(['2030-03-31', 'week', 'ar']);
  });
});

describe('RPT-17: the tax report', () => {
  it('shows taxable amounts and tax by rate and month, in Arabic and English', async () => {
    for (const lang of ['ar', 'en'] as const) {
      await openPanelAt(page, rig, storeId, 'reports/tax', lang);
      const table = page.getByRole('table', { name: t(lang, 'reports.table') });
      await table.waitFor();
      expect(await table.locator('thead th').allInnerTexts()).toContain(t(lang, 'reports.col.net_vat'));
      expect(await table.locator('tbody td[data-col="rate"]').innerText()).toBe('15');
      expect(await table.locator('tbody td[data-col="net_vat"]').innerText()).toContain('16.50');
      expect(await table.locator('tfoot tr').count()).toBe(0);
      await expectNoSidewaysScroll(page);
    }
  });
});

describe('RPT-18: an export from being prepared to the download', () => {
  for (const lang of ['ar', 'en'] as const) {
    it(`in ${lang}`, async () => {
      await openPanelAt(page, rig, storeId, 'reports/sales', lang);
      await page.getByRole('table').waitFor();
      calls.length = 0;
      const button = page.locator('[data-export="sales"]');
      await button.click();
      await expect.poll(() => button.innerText()).toBe(t(lang, 'reports.export.preparing'));
      expect(await button.isDisabled()).toBe(true);
      const link = page.getByRole('link', { name: t(lang, 'reports.export.download') });
      await link.waitFor();
      expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ lang, by: 'day' });
      // The browser's own download does not pass the test's routes; the link is checked and what it points at is fetched.
      // A real download from the real program is test/ui/m7-screens.browser.test.ts.
      const href = await link.getAttribute('href');
      expect(href).toBe('/v1/report-exports/s/e1/file?expires=1&signature=a');
      expect(await link.getAttribute('download')).toBe('sales-2030-04-30.csv');
      expect(await page.evaluate(async (url) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(await (await fetch(url)).arrayBuffer()), href ?? '')).toBe(CSV);
    });
  }

  it('raised no script or policy error on the way', () => {
    expect(problems).toEqual([]);
  });
});
