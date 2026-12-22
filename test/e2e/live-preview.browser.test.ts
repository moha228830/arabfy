// Spec 11.8 in a real browser, over the whole program (boot.ts) and the fake engine: while a first build works, the
// preview frame of the page shows the build's own work as it is written, the bar says «يُبنى الآن» and offers no
// «نشر», the frame changes again when the engine writes again, and when the build ends the frame is the draft with
// its ordinary bar. Run in the `browser` service.
import { chromium, type Browser, type FrameLocator, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootArabfy, type Arabfy } from './boot.ts';

const EMAIL = 'live-preview@example.com';
const PASSWORD = 'correct horse battery';

let arabfy: Arabfy;
let browser: Browser;
let page: Page;

const css = (color: string): string => `body { background-color: ${color} !important; }\n`;

beforeAll(async () => {
  arabfy = await bootArabfy(
    (_input, run) =>
      run > 1
        ? [{ do: 'finish', summary: 'ok' }]
        : [
            { do: 'say', text: 'أبدأ' },
            { do: 'write', path: 'assets/theme.css', content: css('rgb(1, 2, 3)') },
            { do: 'wait', ms: 6000 },
            { do: 'write', path: 'assets/theme.css', content: css('rgb(4, 5, 6)') },
            { do: 'wait', ms: 9000 },
            { do: 'finish', summary: 'ok' },
          ],
    { liveMs: 2500 },
  );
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
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await arabfy?.close();
});

const background = (frame: FrameLocator): Promise<string> =>
  frame.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor, undefined, { timeout: 5000 }).catch(() => '');

describe('the preview frame while a first build works', () => {
  it('shows each write of the build as it happens, under a bar that says it is being built', async () => {
    await page.fill('#hero-input', 'متجر لبيع القهوة');
    await page.click('#hero-send');
    await page.waitForURL(/#\/p\//u);
    const frame = page.frameLocator('#preview-frame');

    // The first write, long before the build ends (it waits 15 s more).
    await expect.poll(() => background(frame), { timeout: 25_000 }).toBe('rgb(1, 2, 3)');
    expect(await page.locator('#live-stop').isVisible(), 'the build is still working').toBe(true);
    expect(await frame.getByText('يُبنى الآن').count(), 'the bar says it is being built').toBeGreaterThan(0);
    expect(await frame.locator('a[href*="confirm=publish"]').count(), 'no publish in a building bar').toBe(0);
    expect(await frame.locator('a[href*="confirm=discard"]').count()).toBe(0);

    // The second write replaces it, still while the build works.
    await expect.poll(() => background(frame), { timeout: 25_000 }).toBe('rgb(4, 5, 6)');
    expect(await page.locator('#live-stop').isVisible(), 'the build is still working').toBe(true);
  });

  it('is the draft again, with its ordinary bar, once the build has ended', async () => {
    await expect.poll(() => page.locator('#live-stop').isVisible(), { timeout: 60_000 }).toBe(false);
    const frame = page.frameLocator('#preview-frame');
    await expect.poll(() => frame.getByText('يُبنى الآن').count(), { timeout: 30_000 }).toBe(0);
    expect(await frame.locator('a[href*="confirm=publish"]').count(), 'the ordinary bar offers «نشر»').toBeGreaterThan(0);
    expect(await background(frame)).toBe('rgb(4, 5, 6)');
    const rows = await arabfy.admin.query<{ n: string }>('SELECT count(*) AS n FROM theme_versions');
    expect(Number(rows.rows[0]?.n)).toBeGreaterThan(0);
  });
});
