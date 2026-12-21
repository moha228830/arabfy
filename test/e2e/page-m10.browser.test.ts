// M10 (audit 12, 13, 22, 25): what the merchant page shows and leads to, from its own box over a real server.
//   the phone example of «اطلب موقعك» is neutral, and is a number the server accepts;
//   the «قريبًا» ribbons stay only on what Arabfy does not do yet (spec 13.2, 12.1);
//   every link the page draws, signed out and signed in, in both languages, leads to a real page (no 404, nothing
//   off the site but the support chat), and the guide's parts exist;
//   the English landing page does not carry the weight of both catalogues on the wire.
// Run in the `browser` service.
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizePhone } from '../../src/modules/compat/application/service-requests.ts';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { startStudioRig, type Merchant, type StudioRig } from '../ui/studio-rig.ts';

let rig: StudioRig;
let browser: Browser;
let merchant: Merchant;
const problems: string[] = [];

const engine = createFakeBuildEngine(() => [{ do: 'finish', summary: 'انتهيت' }]);

beforeAll(async () => {
  rig = await startStudioRig({ engine });
  merchant = await rig.merchant('m10-page@example.com');
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await rig?.close();
});

async function open(language: 'ar' | 'en', signedIn: boolean): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ locale: language, viewport: { width: 1360, height: 900 } });
  await context.addInitScript(([lang, token]) => {
    if (window.top !== window) return;
    if (lang === 'en') localStorage.setItem('nobel.uiLanguage', 'en');
    if (token !== '') localStorage.setItem('nobel.session', token);
  }, [language, signedIn ? merchant.token : ''] as const);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  return { context, page };
}

describe('the phone example of «اطلب موقعك» (audit 24)', () => {
  for (const language of ['ar', 'en'] as const) {
    it(`is neutral, and a number the server accepts, in ${language}`, async () => {
      const { context, page } = await open(language, false);
      await page.goto(`${rig.origin}/`);
      await page.waitForSelector('#order-phone', { state: 'attached' });
      for (const id of ['order-phone', 'svc-phone']) {
        const example = (await page.getAttribute(`#${id}`, 'placeholder')) ?? '';
        expect(example, id).not.toMatch(/50909048|96550909048/u);
        const number = /\+[\d\s]+/u.exec(example)?.[0] ?? '';
        expect(number, `${id}: an international example, written with its country code`).not.toBe('');
        expect(normalizePhone(number), `${id}: what the server accepts`).toBeDefined();
      }
      await context.close();
    });
  }
});

describe('the «قريبًا» ribbons (audit 25)', () => {
  it('stay on what Arabfy has not built, and are gone from the one thing it does: the stock', async () => {
    const { context, page } = await open('ar', false);
    await page.goto(`${rig.origin}/`);
    await page.waitForSelector('#ld-family', { state: 'attached' });
    const cards = await page.$$eval('#ld-family .ld-price-card', (nodes) =>
      nodes.map((node) => ({ title: node.querySelector('h4')?.childNodes[0]?.textContent ?? '', soon: node.querySelector('.sb-suite-tag') !== null })),
    );
    const soon = Object.fromEntries(cards.map((card) => [card.title, card.soon]));
    expect(soon['إدارة المخازن'], 'stock per variant, taken at each order and given back, is built (spec 9.2)').toBe(false);
    for (const title of ['كاشير (POS)', 'مزامنة مع متجرك في سنونو', 'المحاسبة', 'نظام ولاء للعملاء', 'تقييمات أعلى على خرائط جوجل', 'عروض تصل عملاءك', 'تقارير لحظية']) {
      expect(soon[title], `${title} is not built yet`).toBe(true);
    }
    // «تاجر في سنونو؟» stays «قريبًا» by the spec (12.1), and the banner above the home says the same of the suite.
    expect(await page.locator('#start-snoonu .sb-soon').count()).toBe(1);
    expect(await page.locator('#snoonu-suite .sb-suite-tag').count()).toBe(1);
    await context.close();
  });
});

const ALLOWED_OFF_SITE = new Set(['wa.me']);

async function crawl(page: Page): Promise<string[]> {
  // What a person can press: a link the page hides (spec 13.2) leads nowhere they can go.
  const hrefs = await page.$$eval('a[href]', (links) => links.filter((link) => link.getClientRects().length > 0).map((link) => link.getAttribute('href') ?? ''));
  const dead: string[] = [];
  for (const href of new Set(hrefs)) {
    if (href === '' || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('tel:')) continue;
    const url = new URL(href, rig.origin);
    if (url.origin !== new URL(rig.origin).origin) {
      if (url.protocol !== 'https:' || !ALLOWED_OFF_SITE.has(url.hostname)) dead.push(`off the site: ${href}`);
      continue;
    }
    // The sign-in with Google starts at a provider the platform has not enabled; the button is hidden then.
    if (url.pathname.startsWith('/api/')) continue;
    // Asked by the page itself (a node request cannot resolve `*.localhost`), redirects followed as a visitor would.
    const reply = await page.evaluate(async (address) => {
      const answer = await fetch(address);
      return { status: answer.status, text: await answer.text() };
    }, url.href);
    if (reply.status !== 200) dead.push(`${String(reply.status)} ${href}`);
    else if (url.hash !== '' && url.pathname === '/guide' && !reply.text.includes(`id="${url.hash.slice(1)}"`)) dead.push(`no part ${url.hash.slice(1)}: ${href}`);
  }
  return dead;
}

describe('every address the page leads to (audit 19)', () => {
  for (const [language, signedIn] of [['ar', false], ['en', false], ['ar', true], ['en', true]] as const) {
    it(`answers 200 from every link of the ${signedIn ? 'signed-in home' : 'front door'} in ${language}`, async () => {
      const { context, page } = await open(language, signedIn);
      await page.goto(`${rig.origin}/`, { waitUntil: 'networkidle' });
      expect((await page.$$('a[href]')).length).toBeGreaterThan(10);
      expect(await crawl(page)).toEqual([]);
      await context.close();
    });
  }

  it('the guide is the Arabfy guide, and its language follows the page’s', async () => {
    const { context, page } = await open('en', false);
    await page.goto(`${rig.origin}/`, { waitUntil: 'networkidle' });
    const links = await page.$$eval('a[href*="/guide"]', (nodes) => nodes.map((node) => node.getAttribute('href') ?? ''));
    expect(links.length).toBeGreaterThan(0);
    for (const href of links) expect(href, 'the English page opens the English guide').toContain('lang=en');
    await page.goto(`${rig.origin}${links[0] ?? '/guide?lang=en'}`);
    expect(await page.getAttribute('html', 'lang')).toBe('en');
    await context.close();
  });

  it('/legal/refund is a real page, in both languages', async () => {
    const { context, page } = await open('ar', false);
    for (const [path, word] of [['/refund', 'سياسة الاسترداد'], ['/refund?lang=en', 'Refund Policy']] as const) {
      const reply = await page.goto(`${rig.origin}${path}`);
      expect(reply?.status(), path).toBe(200);
      expect(await page.locator('h1').textContent()).toBe(word);
    }
    await context.close();
  });
});

/** The script the page's first load put on the wire, as the browser counted it (compressed bytes, not the text's length). */
async function transferredScript(language: 'ar' | 'en'): Promise<number> {
  const { context, page } = await open(language, false);
  let bytes = 0;
  const pending: Promise<void>[] = [];
  page.on('requestfinished', (request) => {
    if (!new URL(request.url()).pathname.endsWith('.js')) return;
    pending.push(
      request.sizes().then((sizes) => {
        bytes += sizes.responseBodySize + sizes.responseHeadersSize;
      }),
    );
  });
  await page.goto(`${rig.origin}/`, { waitUntil: 'networkidle' });
  await Promise.all(pending);
  await context.close();
  return bytes;
}

describe('the weight of the landing page (audit 22)', () => {
  it('sends the English page well under the 1.28 MB it used to', async () => {
    const ar = await transferredScript('ar');
    const en = await transferredScript('en');
    console.log(`landing JavaScript on the wire: Arabic ${String(ar)} bytes, English ${String(en)} bytes`);
    expect(ar, 'Arabic').toBeLessThan(400_000);
    expect(en, 'English').toBeLessThan(500_000);
  });
});

/** WCAG contrast of two rgb() strings, from what is drawn. */
const luminance = (rgb: string): number => {
  const [r = 0, g = 0, b = 0] = (rgb.match(/[\d.]+/gu) ?? []).slice(0, 3).map(Number).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

/** One theme in the shape `GET /api/sanono` answers. */
const themeCard = (id: string): object => ({ id, name: { ar: id, en: id }, blurb: { ar: 'قالب', en: 'A theme' }, available: true, tier: 'free', tierLabel: { ar: 'مجاني', en: 'Free' }, exampleId: id, version: 1, priceUnits: 0, hasPreview: false });

describe('the selected category tab of «كل القوالب» (audit 4)', () => {
  for (const language of ['ar', 'en'] as const) {
    it(`stays readable while the pointer is on it, in ${language}`, async () => {
      const { context, page } = await open(language, true);
      // The studio rig draws no theme catalogue, so the page is given two sections.
      await page.route(/\/api\/sanono$/u, (route) =>
        route.fulfill({
          json: {
            defaultSection: 'restaurant',
            startable: true,
            sections: [
              { id: 'restaurant', label: { ar: 'مطاعم', en: 'Restaurants' }, soon: 0, themes: [themeCard('r1')] },
              { id: 'fashion', label: { ar: 'أزياء', en: 'Fashion' }, soon: 0, themes: [themeCard('f1')] },
            ],
          },
        }),
      );
      await page.goto(`${rig.origin}/`);
      await page.click('#home-all-templates');
      await page.waitForSelector('#view-sanono:not(.hidden) .sanono-tab[aria-selected="true"]');
      const tab = page.locator('#view-sanono .sanono-tab[aria-selected="true"]').first();
      const drawn = async (): Promise<{ color: string; background: string }> =>
        tab.evaluate((el) => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
      const rest = await drawn();
      await tab.hover();
      await page.waitForTimeout(400);
      const hovered = await drawn();
      expect(contrast(hovered.color, hovered.background), `hovered: ${hovered.color} on ${hovered.background}`).toBeGreaterThanOrEqual(4.5);
      expect(hovered, 'the look is the same as at rest').toEqual(rest);
      await context.close();
    });
  }
});

describe('the page', () => {
  it('had no script error', () => {
    expect(problems).toEqual([]);
  });
});
