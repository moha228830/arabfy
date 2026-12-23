// DSN-6 (spec 11.8): the base theme's interactions, in a real browser. The sliding cart opens after an add and closes
// from the keyboard; the product page switches the variant, the picture and the price; the fixed add bar works on a
// phone; the menu drawer keeps focus inside; motion stops under prefers-reduced-motion; and without JavaScript every
// one of these is an ordinary page (the add button posts and lands on the cart page). DSN_THEME_DIR points the test
// at another theme folder: it is how the test was seen failing against the old base theme.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedProduct } from './db-seed.ts';
import { baseThemeFiles, startHarness, type Harness } from './storefront-kit.ts';

/** The theme under test: themes/base, or the folder DSN_THEME_DIR names. */
async function themeFiles(): Promise<Record<string, string>> {
  const dir = process.env['DSN_THEME_DIR'];
  if (dir === undefined || dir === '') return { ...(await baseThemeFiles()) };
  const files: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(liquid|json|css|js)$/u.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    files[relative(dir, path).split(sep).join('/')] = await readFile(path, 'utf8');
  }
  return files;
}

let h: Harness;
let browser: Browser;
let origin = '';
let port = 0;
const HANDLE = 'oud';

beforeAll(async () => {
  h = await startHarness({ cart: true, sampleMedia: true });
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = h.app.server.address();
  port = typeof bound === 'object' && bound !== null ? bound.port : 0;
  const shop = await h.seedLiveStore('inter-shop', { files: await themeFiles() });
  await seedProduct(h.td, shop.id, {
    handle: HANDLE,
    titleEn: 'Oud',
    titleAr: 'عود',
    descriptionAr: 'عود فاخر.',
    optionNamesAr: ['الحجم'],
    optionNamesEn: ['Size'],
    variants: [
      { titleAr: '30 مل', titleEn: '30 ml', optionsAr: ['30 مل'], optionsEn: ['30 ml'], price: 1000, available: 5 },
      { titleAr: '50 مل', titleEn: '50 ml', optionsAr: ['50 مل'], optionsEn: ['50 ml'], price: 1500, compareAt: 2000, available: 5 },
      { titleAr: '100 مل', titleEn: '100 ml', optionsAr: ['100 مل'], optionsEn: ['100 ml'], price: 2500, available: 0 },
    ],
    images: [{ src: '/sample-media/oud.png' }, { src: '/sample-media/box.png' }],
  });
  origin = `http://inter-shop.stores.localhost:${String(port)}`;
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await h?.close();
});

/** The address the test server really listens on, for a request the test sends in the browser's place. */
function direct(url: string): string {
  return url.replace(/^http:\/\/[^/]+/u, `http://127.0.0.1:${String(port)}`);
}

async function open(path: string, options: { width?: number; height?: number; js?: boolean; reduced?: boolean } = {}): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1440, height: options.height ?? 900 },
    javaScriptEnabled: options.js ?? true,
    reducedMotion: options.reduced === true ? 'reduce' : 'no-preference',
    locale: 'en',
  });
  // The cart cookie is Secure and the test origin is plain http, so the browser would drop it: this keeps the cookie
  // the way a browser on https does, in a small jar of the test's own.
  let cartCookie = '';
  await context.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const headers = await request.allHeaders();
    if (cartCookie !== '') headers['cookie'] = cartCookie;
    if (request.method() !== 'POST') return route.continue({ headers });
    // A post is sent by the test itself (not the browser, which would not send the Secure cookie it was given) and the
    // redirect it earns is followed here, so the cookie is in the jar before the cart page is asked for.
    for (const name of Object.keys(headers)) if (name.startsWith('sec-fetch-') || name === 'origin') delete headers[name];
    headers['host'] = new URL(request.url()).host;
    const posted = await route.fetch({ url: direct(request.url()), headers, maxRedirects: 0 });
    const cookie = posted.headers()['set-cookie'];
    if (cookie !== undefined) cartCookie = cookie.split(';')[0] ?? '';
    const where = posted.headers()['location'];
    if (where === undefined) return route.fulfill({ response: posted });
    return route.fulfill({ response: await route.fetch({ url: direct(new URL(where, request.url()).href), method: 'GET', headers: { ...headers, cookie: cartCookie }, postData: '' }) });
  });
  const page = await context.newPage();
  await page.goto(`${origin}${path}?lang=en`);
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  return { page, context };
}

describe('the cart drawer', () => {
  it('opens after an add without leaving the page, shows the line and the count, and closes with Escape', async () => {
    const { page, context } = await open(`/products/${HANDLE}`);
    const before = page.url();
    await page.locator('[data-add-button]').click();
    await page.waitForSelector('#cart-drawer.is-open');
    expect(page.url()).toBe(before);
    expect((await page.locator('#cart-drawer .line__name').textContent())?.trim()).toBe('Oud');
    expect((await page.locator('.header__count').textContent())?.trim()).toBe('1');
    expect(await page.locator('#cart-drawer').isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#cart-drawer:not(.is-open)');
    for (let i = 0; i < 30 && (await page.locator('#cart-drawer').isVisible()); i += 1) await page.waitForTimeout(100);
    expect(await page.locator('#cart-drawer').isVisible()).toBe(false);
    expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-add-button'))).toBe(true);
    await context.close();
  });

  it('keeps focus inside while open', async () => {
    const { page, context } = await open(`/products/${HANDLE}`);
    await page.locator('[data-add-button]').click();
    await page.waitForSelector('#cart-drawer.is-open');
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.closest('#cart-drawer') !== null)).toBe(true);
    }
    await context.close();
  });
});

describe('the product page', () => {
  it('switches the variant, the price and the sale mark, and keeps a sold-out variant from being chosen', async () => {
    const { page, context } = await open(`/products/${HANDLE}`);
    const chips = page.locator('[data-variants] input[type="radio"]');
    expect(await chips.count()).toBe(3);
    expect(await chips.nth(2).isDisabled()).toBe(true);
    const first = (await page.locator('[data-price-now]').first().textContent())?.trim();
    await page.locator('[data-variants] label').nth(1).click();
    const second = (await page.locator('[data-price-now]').first().textContent())?.trim();
    expect(second).not.toBe(first);
    expect(second).toBe(await chips.nth(1).getAttribute('data-price'));
    expect(await page.locator('[data-price-compare]').isVisible()).toBe(true);
    expect(await page.locator('[data-price-badge]').isVisible()).toBe(true);
    await page.locator('[data-variants] label').nth(0).click();
    expect(await page.locator('[data-price-compare]').isVisible()).toBe(false);
    await context.close();
  });

  it('shows the picture the thumbnail points at', async () => {
    const { page, context } = await open(`/products/${HANDLE}`);
    const thumbs = page.locator('[data-thumb]');
    expect(await thumbs.count()).toBe(2);
    await thumbs.nth(1).click();
    for (let i = 0; i < 40 && !(await thumbs.nth(1).evaluate((el) => el.classList.contains('is-active'))); i += 1) await page.waitForTimeout(100);
    expect(await thumbs.nth(1).evaluate((el) => el.classList.contains('is-active'))).toBe(true);
    // The track scrolls smoothly: wait until the second picture fills it.
    const filled = async (): Promise<boolean> =>
      page.evaluate(() => {
        const track = document.querySelector('[data-gallery-track]');
        const slide = document.querySelectorAll('[data-slide]')[1];
        if (!track || !slide) return false;
        const a = track.getBoundingClientRect();
        const b = slide.getBoundingClientRect();
        return b.left >= a.left - 2 && b.right <= a.right + 2;
      });
    for (let i = 0; i < 40 && !(await filled()); i += 1) await page.waitForTimeout(100);
    expect(await filled()).toBe(true);
    await context.close();
  });

  it('steps the quantity', async () => {
    const { page, context } = await open(`/products/${HANDLE}`);
    await page.locator('[data-qty-step="1"]').click();
    await page.locator('[data-qty-step="1"]').click();
    expect(await page.locator('[data-qty] input').inputValue()).toBe('3');
    await page.locator('[data-qty-step="-1"]').click();
    expect(await page.locator('[data-qty] input').inputValue()).toBe('2');
    await context.close();
  });

  it('shows the fixed add bar on a phone while the page button is out of sight, and it adds to the cart', async () => {
    const { page, context } = await open(`/products/${HANDLE}`, { width: 390, height: 640 });
    await page.waitForSelector('[data-sticky-bar].is-visible');
    await page.waitForTimeout(700); // the bar slides in
    const box = await page.locator('[data-sticky-bar]').boundingBox();
    expect(box).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(640);
    await page.locator('[data-sticky-add]').click();
    await page.waitForSelector('#cart-drawer.is-open');
    expect((await page.locator('#cart-drawer .line__name').textContent())?.trim()).toBe('Oud');
    await context.close();
  });
});

describe('the menu drawer', () => {
  it('opens from the header button on a phone, holds focus, and closes with Escape', async () => {
    const { page, context } = await open('/', { width: 390 });
    await page.locator('[data-drawer-open="menu-drawer"]').click();
    await page.waitForSelector('#menu-drawer.is-open');
    expect(await page.locator('[data-drawer-open="menu-drawer"]').getAttribute('aria-expanded')).toBe('true');
    for (let i = 0; i < 9; i += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.closest('#menu-drawer') !== null)).toBe(true);
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector('#menu-drawer:not(.is-open)');
    await context.close();
  });
});

describe('motion', () => {
  it('runs animations normally and none at all under prefers-reduced-motion', async () => {
    const calm = await open('/', { reduced: true });
    await calm.page.waitForTimeout(400);
    expect(await calm.page.evaluate(() => document.getAnimations().length)).toBe(0);
    await calm.context.close();
    const live = await open('/');
    await live.page.waitForTimeout(400);
    expect(await live.page.evaluate(() => document.getAnimations().length)).toBeGreaterThan(0);
    await live.context.close();
  });
});

describe('without JavaScript', () => {
  it('is an ordinary page: the add button posts and lands on the cart page; no stepper, no bar, no drawer in sight', async () => {
    const { page, context } = await open(`/products/${HANDLE}`, { js: false, width: 390 });
    expect(await page.locator('[data-qty-step]').first().isVisible()).toBe(false);
    expect(await page.locator('[data-sticky-bar]').isVisible()).toBe(false);
    expect(await page.locator('#cart-drawer').isVisible()).toBe(false);
    expect(await page.locator('.header__cart').getAttribute('href')).toMatch(/^\/cart(\?|$)/u);
    await page.locator('[data-add-button]').click();
    await page.waitForSelector('.cart__name');
    expect((await page.locator('.cart__name').textContent())?.trim()).toBe('Oud');
    await context.close();
  });
});
