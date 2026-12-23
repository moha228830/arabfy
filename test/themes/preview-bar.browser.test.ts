// EDT-11 (spec 11.4.1): the engine, not the theme, puts a bar at the top of every preview page — «هذه معاينة،
// والزبائن يرون النسخة المنشورة» with «نشر» and «تجاهل» — and never on a store address. In a real browser: it
// is there and stays at the top while the page scrolls, it pushes the theme down rather than covering it, it holds
// at 320, 390 and 1440 px in both directions, it survives a theme whose CSS tries to hide or restyle everything,
// and it breaks no part of the storefront's policy. Its buttons do nothing on the preview host (which holds no
// session of the merchant's): they go to the platform's panel, which asks for the merchant's own confirmation there.
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedVersion, type SeededStore } from './db-seed.ts';
import { baseThemeFiles, startHarness, type Harness } from './storefront-kit.ts';
import type { ThemeSource } from '../../src/modules/themes/domain/render-types.ts';

const WIDTHS = [320, 390, 1440] as const;
const BAR = 'arabfy-preview-bar';

/** A theme whose own CSS tries everything: hide every element of the page below the body (a theme that blanks the body blanks its own page, bar or not), make text invisible, pull the bar out of flow. */
const HOSTILE = `<style>
  body * { display: none !important; visibility: hidden !important; opacity: 0 !important; color: transparent !important; font-size: 0 !important; }
  ${BAR}, ${BAR} * { display: none !important; position: static !important; height: 0 !important; width: 0 !important; transform: scale(0) !important; }
  body > * { position: fixed !important; top: 0 !important; z-index: 2147483647 !important; }
</style>`;

let h: Harness;
let browser: Browser;
let store: SeededStore & { versionId: string };
let port = 0;
let token = '';
let hostileToken = '';

const previewUrl = (t: string, query = ''): string => `http://${t}--alpha-shop.stores.localhost:${String(port)}/${query}`;
const storeUrl = (query = ''): string => `http://alpha-shop.stores.localhost:${String(port)}/${query}`;

async function hostileTheme(): Promise<ThemeSource> {
  const files = await baseThemeFiles();
  return { ...files, 'layout/theme.liquid': (files['layout/theme.liquid'] ?? '').replace('</head>', `${HOSTILE}</head>`) };
}

beforeAll(async () => {
  h = await startHarness();
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = h.app.server.address();
  port = typeof bound === 'object' && bound !== null ? bound.port : 0;
  store = await h.seedLiveStore('alpha-shop');
  const draft = await seedVersion(h.td, store.id, { final: 'draft', files: await baseThemeFiles() });
  token = (await h.previews.create({ storeId: store.id, versionId: draft })).token;
  const hostile = await seedVersion(h.td, store.id, { final: 'draft', files: await hostileTheme() });
  hostileToken = (await h.previews.create({ storeId: store.id, versionId: hostile })).token;
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await h?.close();
});

interface Seen {
  readonly present: boolean;
  readonly text: string;
  readonly top: number;
  readonly bottom: number;
  readonly firstContentTop: number;
  readonly scrollTopAfter: number;
  readonly overflowX: boolean;
  readonly clipped: boolean;
  readonly dir: string;
  /** The bar's own font family, which its buttons must share. */
  readonly font: string;
  readonly buttons: readonly { readonly label: string; readonly href: string; readonly width: number; readonly height: number; readonly inside: boolean; readonly color: string; readonly size: number; readonly font: string; readonly weight: string }[];
}

/** What the page shows of the bar, measured in the browser: where it is, what it says, and whether anything is cut off. */
async function look(url: string, width: number, locale: string): Promise<{ seen: Seen; csp: string[] }> {
  const context = await browser.newContext({ viewport: { width, height: 700 }, locale });
  const page = await context.newPage();
  const csp: string[] = [];
  page.on('console', (message) => {
    if (/content security policy|refused to/iu.test(message.text())) csp.push(message.text());
  });
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 400));
  // A theme may scroll smoothly: wait for the page to arrive (it stays put if it is too short to scroll).
  for (let tries = 0; tries < 30 && (await page.evaluate(() => window.scrollY)) < 400 && (await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight)); tries += 1) await page.waitForTimeout(50);
  const seen = await page.evaluate((tag): Seen => {
    const host = document.querySelector(tag);
    const root = host?.shadowRoot ?? null;
    if (host === null || root === null) {
      return { present: false, text: '', top: 0, bottom: 0, firstContentTop: 0, scrollTopAfter: 0, overflowX: false, clipped: false, dir: '', font: '', buttons: [] };
    }
    const box = host.getBoundingClientRect();
    const bar = root.querySelector('[data-bar]');
    // The theme's first box in the flow (not a skip link parked off screen), measured where the page is, scrolled or not.
    const content = [...document.body.children].find((el) => el !== host && !['absolute', 'fixed'].includes(getComputedStyle(el).position) && el.getBoundingClientRect().height > 0);
    const links = [...root.querySelectorAll('a')];
    return {
      present: true,
      text: root.textContent?.replace(/\s+/gu, ' ').trim() ?? '',
      top: box.top,
      bottom: box.bottom,
      // Measured at scroll 0 below: the theme's first box must start under the bar.
      firstContentTop: content === undefined ? -1 : content.getBoundingClientRect().top + window.scrollY,
      scrollTopAfter: window.scrollY,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      clipped: bar === null || bar.scrollWidth > bar.clientWidth + 1,
      dir: bar?.getAttribute('dir') ?? '',
      font: bar === null ? '' : getComputedStyle(bar).fontFamily,
      buttons: links.map((a) => {
        const r = a.getBoundingClientRect();
        const style = getComputedStyle(a);
        return { label: a.textContent?.trim() ?? '', href: a.href, width: r.width, height: r.height, inside: r.left >= -0.5 && r.right <= window.innerWidth + 0.5, color: style.color, size: Number.parseFloat(style.fontSize), font: style.fontFamily, weight: style.fontWeight };
      }),
    };
  }, BAR);
  await context.close();
  return { seen, csp };
}

describe.each([['ar', 'rtl', 'هذه معاينة، والزبائن يرون النسخة المنشورة', 'نشر', 'تجاهل'], ['en', 'ltr', 'This is a preview — customers still see the published version', 'Publish', 'Discard']] as const)(
  'a preview page in %s',
  (language, direction, sentence, publish, discard) => {
    it.each(WIDTHS)('shows the bar at the top, whole, in its own direction, at %i px', async (width) => {
      const { seen, csp } = await look(previewUrl(token, `?lang=${language}`), width, language);
      expect(seen.present).toBe(true);
      expect(seen.text).toContain(sentence);
      expect(seen.buttons.map((b) => b.label)).toEqual([publish, discard]);
      expect(seen.dir).toBe(direction);
      // Still at the top after the page scrolled 400 px: the bar stays in view.
      expect(seen.scrollTopAfter).toBeGreaterThan(0);
      expect(seen.top).toBe(0);
      expect(seen.bottom).toBeGreaterThan(20);
      expect(seen.overflowX).toBe(false);
      expect(seen.clipped).toBe(false);
      for (const button of seen.buttons) {
        expect(button.inside, `${button.label} is inside the window`).toBe(true);
        expect(button.height, `${button.label} is tall enough to touch`).toBeGreaterThanOrEqual(32);
        expect(button.size).toBeGreaterThanOrEqual(12);
        // The buttons are written in the bar's own font, not the browser's default one, which has no Arabic and splits its letters.
        expect(button.font, `${button.label} is in the bar's font`).toBe(seen.font);
        expect(button.weight).toBe('600');
      }
      expect(csp).toEqual([]);
    });

    it('pushes the theme down: its first box starts below the bar, not under it', async () => {
      const { seen } = await look(previewUrl(token, `?lang=${language}`), 390, language);
      expect(seen.firstContentTop).toBeGreaterThanOrEqual(seen.bottom - 0.5);
    });
  },
);

describe('a theme that tries to hide everything', () => {
  it.each(WIDTHS)('cannot hide, shrink or recolour the bar at %i px', async (width) => {
    const { seen } = await look(previewUrl(hostileToken, '?lang=en'), width, 'en');
    expect(seen.present).toBe(true);
    expect(seen.text).toContain('This is a preview');
    expect(seen.top).toBe(0);
    expect(seen.bottom).toBeGreaterThan(20);
    expect(seen.buttons).toHaveLength(2);
    for (const button of seen.buttons) {
      expect(button.width).toBeGreaterThan(30);
      expect(button.size).toBeGreaterThanOrEqual(12);
      expect(button.color).not.toBe('rgba(0, 0, 0, 0)');
    }
  });
});

describe('the store address', () => {
  it('carries no bar, no sentence of it and no template for it, in either language', async () => {
    for (const language of ['ar', 'en']) {
      const page = (await h.get('alpha-shop.stores.localhost', `/?lang=${language}`)).body;
      expect(page).not.toContain(BAR);
      expect(page).not.toContain('shadowrootmode');
      expect(page).not.toContain('هذه معاينة');
      expect(page).not.toContain('This is a preview');
      const { seen } = await look(storeUrl(`?lang=${language}`), 390, language);
      expect(seen.present).toBe(false);
    }
  });
});

describe('the bar is the engine\'s, and a policy-clean page', () => {
  it('adds no script of its own: the page has no inline script and no event attribute', async () => {
    const page = (await h.get(`${token}--alpha-shop.stores.localhost`, '/?lang=en')).body;
    expect([...page.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gu)]).toEqual([]);
    expect(page).not.toMatch(/\son[a-z]+=/iu);
    expect(page).not.toMatch(/javascript:/iu);
  });

  it('is on every kind of preview page, an engine-written 404 of the theme included', async () => {
    for (const path of ['/collections/all', '/products/nothing-here', '/cart', '/pages/about']) {
      const page = (await h.get(`${token}--alpha-shop.stores.localhost`, `${path}?lang=en`)).body;
      expect(page, path).toContain(BAR);
    }
  });
});

describe('the buttons', () => {
  it('act on nothing here: they lead to the platform\'s panel for this store, whose own screen asks for confirmation', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 800 }, locale: 'en' });
    const page = await context.newPage();
    const writes: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET') writes.push(`${request.method()} ${request.url()}`);
    });
    // The platform's host is not served by this harness: what matters is where the browser is sent.
    const platform = /^http:\/\/arabfy\.localhost\//u;
    await page.route(platform, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>panel</title>' }));
    for (const [label, action] of [['Publish', 'publish'], ['Discard', 'discard']] as const) {
      await page.goto(previewUrl(token, '?lang=en'));
      await page.locator(BAR).getByRole('link', { name: label }).click();
      await page.waitForURL(platform);
      expect(page.url()).toBe(`http://arabfy.localhost/panel/#/stores/${store.id}/customize?confirm=${action}`);
    }
    expect(writes).toEqual([]);
    // The preview host kept nothing of the merchant: no cookie of its own was set by the bar.
    expect((await context.cookies(previewUrl(token))).filter((c) => /session|csrf/iu.test(c.name))).toEqual([]);
    await context.close();
  });
});
