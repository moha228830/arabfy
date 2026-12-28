// UI-10 in real Chromium: register, see the recovery codes, reach the home, make a project, sign out,
// sign in again and see the project. The page is nobel's, untouched; the server is Arabfy's, on a real
// database (rig.ts). Run in the `browser` service.
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPageRig, type PageRig } from './rig.ts';

let rig: PageRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
/** The five codes the sheet showed at registration. */
let savedCodes: string[] = [];
const problems: string[] = [];
/** Every answer of 400 or more, as `status METHOD path` with ids folded to :id. */
const refused: string[] = [];

const EMAIL = 'journey@example.com';
const PASSWORD = 'correct horse battery';
const NEW_PASSWORD = 'a brand new secret';
const PROJECT = 'متجر العطور';

beforeAll(async () => {
  rig = await startPageRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    // A refused request logs this line without its address; `refused` holds the address.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) problems.push(`console: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() < 400) return;
    const path = new URL(response.url()).pathname.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/gu, ':id');
    refused.push(`${String(response.status())} ${response.request().method()} ${path}`);
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

async function signInWith(email: string, password: string): Promise<void> {
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.click('#auth-submit');
}

describe('UI-10: a merchant’s first visit', () => {
  it('registers and is shown five recovery codes of twelve characters', async () => {
    await page.goto(`${rig.origin}/`);
    await page.click('#ld-signup');
    await page.waitForSelector('#auth:not(.hidden)');
    // «ابدأ الآن» opens the sheet already on registration.
    expect(await page.textContent('#auth-submit')).toContain('أنشئ حسابك');
    await signInWith(EMAIL, PASSWORD);
    await page.waitForSelector('#step-codes:not(.hidden)');
    const codes = (await page.textContent('#codes-list'))?.split(/\s+/u).filter((line) => line !== '') ?? [];
    expect(codes).toHaveLength(5);
    savedCodes = codes;
    for (const code of codes) expect(code.replaceAll('-', '')).toMatch(/^[A-Z0-9]{12}$/u);
  });

  it('reaches the home once the codes are saved, signed in as that address', async () => {
    await page.click('#codes-done');
    await page.waitForSelector('#view-dashboard:not(.hidden)');
    await page.waitForSelector('#hero-input');
    expect(await page.evaluate(() => localStorage.getItem('nobel.session'))).toMatch(/^.{20,}$/u);
    await page.click('#user-btn');
    expect(await page.textContent('.menu button:first-child')).toContain(EMAIL);
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);
  });

  it('makes a project from the prompt box, and the server holds it', async () => {
    await page.fill('#hero-input', PROJECT);
    await page.click('#hero-send');
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const token = localStorage.getItem('nobel.session') ?? '';
          const reply = await fetch('/api/projects', { headers: { authorization: `Bearer ${token}` } });
          const body: unknown = await reply.json();
          return typeof body === 'object' && body !== null && 'projects' in body && Array.isArray(body.projects) ? body.projects.length : -1;
        }),
      )
      .toBe(1);
    // The build screen it opens is the editor, which is m6: its three routes answer 404 until then.
    await page.waitForURL(/#\/p\//u);
    await page.evaluate(() => {
      location.hash = '#/';
    });
    await page.waitForSelector('#view-dashboard:not(.hidden)');
  });

  it('signs out from the account menu, and the page asks to sign in again', async () => {
    await page.click('#user-btn');
    await page.click('.menu button.danger');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('nobel.session'))).toBeNull();
  });

  it('signs in again and sees the project it made', async () => {
    // Signing out leaves the sheet open on its own, on registration; one press turns it to sign-in.
    await page.waitForSelector('#auth:not(.hidden)');
    await page.click('#auth-switch');
    expect(await page.textContent('#auth-submit')).toContain('دخول');
    await signInWith(EMAIL, PASSWORD);
    await page.waitForSelector('#view-dashboard:not(.hidden)');
    await expect.poll(() => page.textContent('#cards')).toContain(PROJECT);
    // The card is visible to the merchant, not merely in the markup.
    expect(await page.locator('#cards').getByText(PROJECT).first().isVisible()).toBe(true);
  });

  it('signs out again and recovers the account with one saved code and a new password', async () => {
    await page.click('#user-btn');
    await page.click('.menu button.danger');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.click('#auth-switch');
    await page.fill('#email', EMAIL);
    // Nobel's own path: «نسيت كلمة المرور؟» carries the typed address across.
    await page.click('#auth-forgot');
    await page.waitForSelector('#step-recover:not(.hidden)');
    expect(await page.inputValue('#recover-email')).toBe(EMAIL);
    await page.fill('#recover-code', savedCodes[0] ?? '');
    await page.fill('#recover-password', NEW_PASSWORD);
    await page.click('#recover-submit');
    // A good code signs the merchant straight in, to the home with the project.
    await page.waitForSelector('#view-dashboard:not(.hidden)');
    await expect.poll(() => page.textContent('#cards')).toContain(PROJECT);
  });

  it('refuses the old password after recovery and accepts the new one', async () => {
    await page.click('#user-btn');
    await page.click('.menu button.danger');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.click('#auth-switch');
    await signInWith(EMAIL, PASSWORD);
    await expect.poll(() => page.textContent('#auth-note')).toContain('البريد أو كلمة المرور غير صحيحة');
    expect(await page.evaluate(() => localStorage.getItem('nobel.session'))).toBeNull();
    await signInWith(EMAIL, NEW_PASSWORD);
    await page.waitForSelector('#view-dashboard:not(.hidden)');
  });

  it('refuses the same code a second time', async () => {
    await page.click('#user-btn');
    await page.click('.menu button.danger');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.click('#auth-switch');
    await page.click('#auth-forgot');
    await page.waitForSelector('#step-recover:not(.hidden)');
    await page.fill('#recover-email', EMAIL);
    await page.fill('#recover-code', savedCodes[0] ?? '');
    await page.fill('#recover-password', 'yet another secret');
    await page.click('#recover-submit');
    await expect.poll(() => page.textContent('#auth-note')).toContain('البريد أو رمز الاستعادة غير صحيح');
    expect(await page.evaluate(() => localStorage.getItem('nobel.session'))).toBeNull();
    // And the password it tried to set did not take: the one from the recovery still signs in.
    await page.click('#recover-cancel');
    await signInWith(EMAIL, NEW_PASSWORD);
    await page.waitForSelector('#view-dashboard:not(.hidden)');
  });

  it('shows no Google sign-in anywhere: landing, registration sheet and sign-in sheet', async () => {
    const anonymous = await browser.newPage({ locale: 'ar' });
    anonymous.setDefaultTimeout(8000);
    await anonymous.goto(`${rig.origin}/`);
    await anonymous.waitForSelector('#ld-signup');
    await anonymous.waitForLoadState('networkidle');
    const google = async (): Promise<number> =>
      anonymous.evaluate(
        () =>
          [...document.querySelectorAll('a, button')].filter(
            (el) => el.getClientRects().length > 0 && (/google/iu.test(el.getAttribute('href') ?? '') || /google|جوجل|غوغل/iu.test(el.textContent ?? '')),
          ).length,
      );
    expect(await google()).toBe(0);
    await anonymous.click('#ld-signup');
    await anonymous.waitForSelector('#auth:not(.hidden)');
    expect(await google()).toBe(0);
    await anonymous.click('#auth-switch');
    expect(await google()).toBe(0);
    await anonymous.close();
  });

  it('had no script error, no console error and no refused request but the editor’s own (m6)', () => {
    expect(problems).toEqual([]);
    // The editor's routes answer 503 while no studio runs in this rig (m6), and the two refusals the recovery tests provoke on purpose.
    const notYet = new Set(['503 POST /api/projects/:id/prompt', '503 GET /api/projects/:id/state', '503 GET /api/projects/:id/events', '401 POST /api/auth/login', '401 POST /api/auth/recover']);
    expect(refused.filter((line) => !notYet.has(line))).toEqual([]);
  });
});
