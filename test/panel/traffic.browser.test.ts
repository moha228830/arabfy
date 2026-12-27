// The visits and sources screen in real Chromium (spec 18.11, TRF-18): the funnel with a rate at every step,
// sessions and conversion by source and by campaign, in Arabic and English (light only); and where an order came from,
// on the order's own page.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { json } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { detail } from './sales-fixtures.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const ar = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('ar', key, gaps);
const en = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('en', key, gaps);

const steps = (sessions: number, viewedProduct: number, addedToCart: number, reachedCheckout: number, ordered: number) => ({
  sessions, visitors: sessions, viewedProduct, addedToCart, reachedCheckout, ordered, orders: ordered,
});

const REPORT = {
  from: '2030-01-01',
  to: '2030-01-30',
  grain: 'day',
  timeZone: 'Asia/Riyadh',
  totals: steps(200, 120, 50, 30, 10),
  series: [{ date: '2030-01-05', sessions: 200, visitors: 180, orders: 10 }],
  sources: [{ source: 'search', ...steps(80, 60, 30, 20, 8) }, { source: 'social', ...steps(120, 60, 20, 10, 2) }],
  campaigns: [{ campaign: 'Spring', utmSource: 'meta', utmMedium: 'cpc', ...steps(40, 30, 10, 8, 4) }],
  landingPages: [{ page: 'product', id: 'p1', titleAr: 'شمعة', titleEn: 'Candle', ...steps(90, 90, 20, 10, 3) }],
  products: [{ productId: 'p1', titleAr: 'شمعة', titleEn: 'Candle', viewed: 100, addedToCart: 25 }],
  devices: [{ device: 'mobile', ...steps(150, 90, 40, 25, 8) }],
};

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];
const asked: string[] = [];
const world = { report: REPORT as Record<string, unknown> };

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
  await context.route(/\/v1\/stores\/[^/]+\/(traffic|sales)(\/|\?|$)/u, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/v1\/stores\/[^/]+/u, '');
    if (path === '/traffic/report') {
      asked.push(url.search);
      return json(route, 200, world.report);
    }
    if (path === '/sales/orders/o1') return json(route, 200, detail({ traffic: { source: 'paid', utmSource: 'meta', utmMedium: 'cpc', utmCampaign: 'Spring' } }));
    if (path === '/sales/orders/o1/history') return json(route, 200, []);
    return json(route, 404, { code: 'not_found', message: path });
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

const rowOf = (table: MessageKey, say: typeof ar, text: string) => page.getByRole('table', { name: say(table) }).getByRole('row').filter({ hasText: text });

describe('the visits and sources screen', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'traffic@example.com', 'متجر الشموع');
  });

  for (const [language, say] of [['ar', ar], ['en', en]] as const) {
    it(`draws the funnel and the sources with their rates in ${language} (TRF-18)`, async () => {
      await openPanelAt(page, rig, storeId, 'traffic', language);
      const funnel = page.getByRole('table', { name: say('traffic.funnel.table') });
      await funnel.locator('tbody tr').nth(4).waitFor();
      const rows = await funnel.locator('tbody tr').allInnerTexts();
      expect(rows.map((r) => r.split('\t').map((c) => c.trim()))).toEqual([
        [say('traffic.step.sessions'), '200', '100%'],
        [say('traffic.step.viewed'), '120', '60%'],
        [say('traffic.step.carted'), '50', '25%'],
        [say('traffic.step.checkout'), '30', '15%'],
        [say('traffic.step.ordered'), '10', '5%'],
      ]);
      expect(await rowOf('traffic.sources.table', say, say('traffic.source.search')).innerText()).toMatch(/80\s+8\s+10%/u);
      expect(await rowOf('traffic.sources.table', say, say('traffic.source.social')).innerText()).toMatch(/120\s+2\s+1\.7%/u);
      expect(await rowOf('traffic.campaigns.table', say, 'Spring').innerText()).toMatch(/meta.*cpc[\s\S]*40\s+4\s+10%/u);
      expect(await rowOf('traffic.products.table', say, language === 'ar' ? 'شمعة' : 'Candle').innerText()).toMatch(/100\s+25\s+25%/u);
      expect(await rowOf('traffic.landing.table', say, language === 'ar' ? 'شمعة' : 'Candle').innerText()).toContain('90');
      expect(await rowOf('traffic.devices.table', say, say('traffic.device.mobile')).innerText()).toContain('150');
      expect(await rowOf('traffic.series.table', say, '180').count()).toBe(1);
      await expectNoSidewaysScroll(page);
      if (language === 'en') expect(await arabicOfItsOwn(page, /متجر الشموع|شمعة|العربية/gu)).toBeNull();
      await page.screenshot({ path: `${SHOTS}traffic.${language}.png`, fullPage: true });
    });
  }

  it('asks again with the grain the merchant picks', async () => {
    await openPanelAt(page, rig, storeId, 'traffic', 'en');
    await page.getByLabel(en('traffic.grain')).selectOption('week');
    await page.getByRole('button', { name: en('traffic.show') }).click();
    await expect.poll(() => asked.at(-1)).toContain('grain=week');
  });

  it('says plainly when nothing has been counted yet', async () => {
    world.report = { ...REPORT, totals: steps(0, 0, 0, 0, 0), series: [], sources: [], campaigns: [], landingPages: [], products: [], devices: [] };
    await openPanelAt(page, rig, storeId, 'traffic');
    await page.getByText(ar('traffic.empty')).waitFor();
  });

  it('shows on an order where it came from (TRF-10)', async () => {
    await openPanelAt(page, rig, storeId, 'orders/o1', 'en');
    const card = page.getByRole('region', { name: en('order.summary') });
    await card.getByText(en('traffic.source.paid'), { exact: false }).waitFor();
    expect(await card.innerText()).toContain('meta / cpc / Spring');
    expect(problems).toEqual([]);
  });
});
