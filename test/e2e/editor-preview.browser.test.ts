// M9 (audit 20): the editor's preview frame is never left white. A store started from a ready theme is opened in
// the editor of the page, and the frame draws the store's own name. Over the whole program (boot.ts), the way a
// merchant gets there, the store still waiting for review included. Run in the `browser` service.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootArabfy, type Arabfy } from './boot.ts';

const EMAIL = 'preview-merchant@example.com';
const PASSWORD = 'correct horse battery';
const STORE_NAME = 'متجر الشموع';

let arabfy: Arabfy;
let browser: Browser;
let page: Page;
let storeId = '';
const frameProblems: string[] = [];

beforeAll(async () => {
  arabfy = await bootArabfy();
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  // The first render of a store is slow on a cold server: the preview host answers its first request late.
  let held = false;
  await page.route(/--[^/]*\.stores\.localhost/u, async (route) => {
    if (!held) {
      held = true;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    await route.continue();
  });
  page.on('console', (message) => {
    // The theme's web fonts are refused by the preview's policy (audit 23, the storefront's own item): not this test's.
    if (message.type() === 'error' && !message.text().includes('fonts.googleapis.com')) frameProblems.push(`console: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('/api/')) frameProblems.push(`${String(response.status())} ${response.url()}`);
  });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await arabfy?.close();
});

async function signUpAndStart(): Promise<void> {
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
  await page.click('#home-all-templates');
  await page.waitForSelector('#view-sanono:not(.hidden)');
  const card = page.locator('.sanono-card.sanono-live', { has: page.getByRole('heading', { name: 'الأساسي' }) });
  await card.getByRole('button', { name: 'ابدأ', exact: true }).click();
  const sheet = page.locator('.sanono-sheet');
  await sheet.getByLabel('اسم المتجر').fill(STORE_NAME);
  await sheet.getByLabel('الدولة').selectOption('SA');
  await sheet.getByLabel('واتساب', { exact: true }).fill('0501234567');
  await sheet.getByLabel('الإيميل').fill(EMAIL);
  await sheet.getByLabel('كلمة المرور').fill(PASSWORD);
  await sheet.getByRole('button', { name: 'استخدم مجانًا' }).click();
  await page.waitForURL(/#\/p\/[0-9a-f-]{36}/u);
  storeId = /#\/p\/([0-9a-f-]{36})/u.exec(page.url())?.[1] ?? '';
}

describe('the editor of a store just started from a ready theme', () => {
  it('opens, and the preview frame draws the store’s name, not a white page', async () => {
    await signUpAndStart();
    expect(storeId).toMatch(/^[0-9a-f-]{36}$/u);
    const row = await arabfy.admin.query<{ status: string }>('SELECT status FROM stores WHERE id = $1', [storeId]);
    // The store is still waiting for the platform's review, as a real merchant's is.
    expect(row.rows[0]?.status).toBe('pending_review');
    await page.waitForSelector('#preview-frame');
    // While the frame's first document is on its way the pane says so; it is never an empty white box.
    const waiting = page.locator('#stage .frame-wrap .stage-wait');
    await waiting.waitFor({ state: 'visible' });
    expect(await waiting.textContent()).toContain('يُحمَّل مشروعك');
    const covered = await page.locator('#stage .frame-wrap').evaluate((wrap) => {
      const over = wrap.querySelector('.stage-wait');
      const a = wrap.getBoundingClientRect();
      const b = over?.getBoundingClientRect();
      return b !== undefined && Math.abs(a.width - b.width) < 2 && Math.abs(a.height - b.height) < 2;
    });
    expect(covered, 'the wait covers the whole frame').toBe(true);
    await expect.poll(() => page.locator('#preview-frame').getAttribute('src'), { timeout: 30_000 }).toMatch(/^http:\/\//u);
    const frame = page.frameLocator('#preview-frame');
    await expect
      .poll(async () => ((await frame.locator('body').textContent({ timeout: 5000 }).catch(() => '')) ?? '').trim(), { timeout: 30_000 })
      .toContain(STORE_NAME);
  });

  it('the frame is drawn: it has size and its page is not blank', async () => {
    const box = await page.locator('#preview-frame').boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(300);
    expect(box?.height ?? 0).toBeGreaterThan(300);
    const frame = page.frameLocator('#preview-frame');
    const shown = await frame.locator('body').evaluate((body) => ({ text: (body.textContent ?? '').trim().length, children: body.children.length }));
    expect(shown.children).toBeGreaterThan(0);
    expect(shown.text).toBeGreaterThan(20);
    await expect.poll(() => page.locator('#stage .frame-wrap .stage-wait').count(), { message: 'the wait is gone once the frame is in', timeout: 20_000 }).toBe(0);
  });

  it('left no failed request or console error behind', () => {
    expect(frameProblems).toEqual([]);
  });
});
