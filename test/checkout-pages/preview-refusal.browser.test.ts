// R7-5 in a real browser: the page that refuses a checkout from a preview is styled (not raw text), carries the
// preview bar at the top, reads in the page's language and direction, and does not scroll sideways, at 390 and 1440.
// Run in the `browser` service.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let browser: Browser;
let page: Page;
let shop: Shop;
let origin = '';

beforeAll(async () => {
  kit = await startPages({ previewBar: true });
  await kit.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = kit.app.server.address();
  const port = typeof bound === 'object' && bound !== null ? bound.port : 0;
  shop = await kit.shop();
  origin = `http://0123456789abcdef0123--${shop.subdomain}.stores.localhost:${String(port)}`;
  browser = await chromium.launch();
  page = await (await browser.newContext({ locale: 'ar' })).newPage();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await kit?.close();
});

/** What the refusal page shows of itself, measured. */
async function refusal(lang: 'ar' | 'en', width: number): Promise<{ bar: boolean; barTop: number; barText: string; dir: string; headingSize: number; font: string; backHeight: number; cardWidth: number; overflowX: boolean; title: string }> {
  await page.setViewportSize({ width, height: 800 });
  // A page of the preview with a form that posts to /checkout, as the cart's button does; the browser then draws the answer.
  await page.goto(`${origin}/cart.json`);
  await page.evaluate((l) => {
    document.body.innerHTML = `<form id="f" method="post" action="/checkout"><input type="hidden" name="lang" value="${l}"></form>`;
    const form = document.getElementById('f');
    if (form instanceof HTMLFormElement) form.submit();
  }, lang);
  await page.waitForSelector('.card');
  return page.evaluate(() => {
    const bar = document.querySelector('arabfy-preview-bar');
    const inner = bar?.shadowRoot?.querySelector<HTMLElement>('.bar');
    const heading = document.querySelector('h1');
    const back = document.querySelector<HTMLElement>('a.back');
    const card = document.querySelector<HTMLElement>('.card');
    return {
      bar: bar !== null,
      barTop: Math.round(bar?.getBoundingClientRect().top ?? -1),
      barText: inner?.textContent?.trim() ?? '',
      dir: getComputedStyle(document.documentElement).direction,
      headingSize: heading === null ? 0 : parseFloat(getComputedStyle(heading).fontSize),
      font: heading === null ? '' : getComputedStyle(heading).fontFamily,
      backHeight: Math.round(back?.getBoundingClientRect().height ?? 0),
      cardWidth: Math.round(card?.getBoundingClientRect().width ?? 0),
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      title: document.title,
    };
  });
}

describe.each(['ar', 'en'] as const)('the refusal page in %s', (lang) => {
  it.each([390, 1440])('is a styled page under the preview bar at %i px', async (width) => {
    const seen = await refusal(lang, width);
    expect(seen.bar, 'the preview bar is missing').toBe(true);
    expect(seen.barTop).toBe(0);
    expect(seen.barText).toContain(lang === 'ar' ? 'هذه معاينة' : 'This is a preview');
    expect(seen.dir).toBe(lang === 'ar' ? 'rtl' : 'ltr');
    expect(seen.headingSize, 'the heading is unstyled').toBeGreaterThan(20);
    expect(seen.font).toContain('system-ui');
    expect(seen.backHeight).toBeGreaterThanOrEqual(44);
    expect(seen.cardWidth).toBeGreaterThan(280);
    expect(seen.overflowX).toBe(false);
    expect(seen.title).toBe(lang === 'ar' ? 'هذه معاينة' : 'This is a preview');
  });
});
