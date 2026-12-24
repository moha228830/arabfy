// R7-2: a project whose build failed (the fake engine fails a request that says FAILME). What the merchant must see
// in the page, in Arabic and English at a desktop and a phone width: a failed preview that does not spin, «نشر»
// disabled with its reason while nothing was built, a pill that reads whole, and «أعد المحاولة» that sends the same
// request again. Run in the `browser` service.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootArabfy, type Arabfy } from './boot.ts';

const EMAIL = 'failed-build@example.com';
const PASSWORD = 'correct horse battery';

let arabfy: Arabfy;
let browser: Browser;
let page: Page;

beforeAll(async () => {
  // The first run of a request fails at once; its retry takes a moment (so the page can be seen building again) and fails too.
  // A retry is told by its own words being asked before, not by the engine's run count, which the four cases share.
  const asked = new Set<string>();
  arabfy = await bootArabfy((input) => {
    if (!/FAILME/u.test(input.instructions)) return [{ do: 'finish', summary: 'ok' }];
    const retry = asked.has(input.instructions);
    asked.add(input.instructions);
    return [{ do: 'say', text: 'start' }, ...(retry ? ([{ do: 'wait', ms: 7000 }] as const) : []), { do: 'fail', cause: 'engine', retryable: false, message: 'mcp__nobel__write exploded: ENOENT /work/theme' }];
  });
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto(`${arabfy.origin}/`);
  await page.click('#ld-signup');
  await page.waitForSelector('#auth:not(.hidden)');
  await page.fill('#email', EMAIL);
  await page.fill('#password', PASSWORD);
  await page.click('#auth-submit');
  await page.waitForSelector('#step-codes:not(.hidden)');
  await page.click('#codes-done');
  await page.waitForSelector('#view-dashboard:not(.hidden)');
  await arabfy.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE email = $1', [EMAIL]);
  // One project for each of the four readings below.
  await arabfy.admin.query('UPDATE plans SET max_stores = 10');
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await arabfy?.close();
});

const WORDS = {
  ar: { title: 'تعذّر بناء موقعك', retry: 'أعد المحاولة', pill: 'تعذّر بناء الموقع', reason: 'تعذّر إكمال البناء', publish: 'لا يمكن النشر' },
  en: { title: 'Your site could not be built', retry: 'Try again', pill: 'Site build failed', reason: 'could not be completed', publish: 'cannot publish' },
} as const;

for (const lang of ['ar', 'en'] as const) {
  for (const width of [1440, 390]) {
    describe(`a first build that failed, ${lang} at ${String(width)}`, () => {
      it('shows a failed preview, a disabled «نشر», a whole pill, and sends the request again on «أعد المحاولة»', async () => {
        const words = WORDS[lang];
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${arabfy.origin}/`);
        await page.evaluate((l) => { localStorage.setItem('nobel.uiLanguage', l); }, lang);
        await page.reload();
        await page.waitForSelector('#view-dashboard:not(.hidden)');
        const asked = arabfy.engine.runs.length;
        await page.fill('#hero-input', `FAILME watches ${lang} ${String(width)}`);
        await page.click('#hero-send');
        await page.waitForURL(/#\/p\//u);

        const stage = page.locator('#stage .stage-wait');
        const retry = stage.locator('.stage-wait-retry');
        await retry.waitFor({ state: 'visible', timeout: 30_000 });
        // The preview: a failure, in words, with no ring and no bar turning.
        await expect.poll(() => stage.locator('.stage-wait-title').innerText()).toBe(words.title);
        expect(await stage.locator('.stage-wait-note').innerText()).toContain(words.reason);
        expect(await stage.locator('.busy-ring').isVisible(), 'the ring still turns').toBe(false);
        expect(await stage.locator('.stage-wait-bar').isVisible(), 'the bar still runs').toBe(false);
        expect(await retry.innerText()).toBe(words.retry);
        const box = await retry.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

        // «نشر»: disabled, and says why.
        const publish = page.locator('#publish-btn');
        expect(await publish.isDisabled(), 'publish is enabled').toBe(true);
        expect((await publish.getAttribute('title'))?.toLowerCase()).toContain(words.publish.toLowerCase());

        // The pill: one reading, not cut, its sentence not doubled.
        const pill = page.locator('#agent-state');
        expect(await pill.innerText()).toBe(words.pill);
        if (await pill.isVisible()) {
          const cut = await pill.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
          expect(cut, 'the pill is cut').toBe(false);
        }

        // «أعد المحاولة» sends the same request again; while it builds there is no failure on the stage.
        await retry.click();
        await expect.poll(() => arabfy.engine.runs.length).toBe(asked + 2);
        expect(arabfy.engine.runs[asked + 1]?.instructions).toContain(`FAILME watches ${lang} ${String(width)}`);
        await expect.poll(() => stage.locator('.stage-wait-retry').count(), { timeout: 15_000 }).toBe(0);
        expect(await stage.locator('.stage-wait-title').innerText()).not.toBe(words.title);
        // …and when it fails again, the way on is offered again.
        await retry.waitFor({ state: 'visible', timeout: 30_000 });
      });
    });
  }
}
