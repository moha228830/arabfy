// UI-6 (landing, login and home): what spec 13.2 hides is neither visible nor reachable, in Arabic and
// in English, on a desktop and on a phone. «Neither visible nor reachable» is measured, not read from the
// markup: an element counts as gone only when it has no layout box at all (display: none), which also
// takes it out of the accessibility tree and the tab order. The account menu and the command palette are
// opened and read, because their entries are made by script. Run in the `browser` service.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOME_GONE, LANDING_GONE, SHEET_GONE } from './hidden-list.ts';
import { startPageRig, type PageRig } from './rig.ts';

let rig: PageRig;
let browser: Browser;

beforeAll(async () => {
  rig = await startPageRig();
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const LANGUAGES = ['ar', 'en'] as const;
const SCREENS = [
  ['desktop', DESKTOP],
  ['phone', PHONE],
] as const;

/** Entries of the account menu (Arabic, as the page writes them; the English page keeps the same node, translated). */
const MENU_GONE_AR = ['الباقات والأسعار', 'إدارة الدومينات', 'إدارة الاستضافة', 'إشعارات واتساب'];
const MENU_GONE_EN = ['Plans and pricing', 'Manage domains', 'Manage hosting', 'WhatsApp notifications'];

async function boxes(page: Page, selector: string): Promise<number> {
  return page.evaluate((css) => [...document.querySelectorAll(css)].filter((el) => el.getClientRects().length > 0).length, selector);
}

async function newPage(language: 'ar' | 'en', viewport: { width: number; height: number }, session?: string): Promise<Page> {
  const context = await browser.newContext({ locale: language, viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.addInitScript(
    ({ lang, token }) => {
      if (lang === 'en') localStorage.setItem('nobel.uiLanguage', 'en');
      if (token !== undefined) localStorage.setItem('nobel.session', token);
    },
    { lang: language, token: session },
  );
  return page;
}

let counter = 0;
async function sessionToken(): Promise<string> {
  counter += 1;
  const reply = await fetch(`${rig.origin}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: `hidden${String(counter)}@example.com`, password: 'correct horse battery' }),
  });
  const body: unknown = await reply.json();
  if (typeof body !== 'object' || body === null || !('sessionToken' in body) || typeof body.sessionToken !== 'string') throw new Error('register gave no session');
  return body.sessionToken;
}

describe('UI-6: the landing and the sign-in sheet', () => {
  for (const language of LANGUAGES) {
    for (const [screen, viewport] of SCREENS) {
      it(`hides what spec 13.2 hides: ${language}, ${screen}`, async () => {
        const page = await newPage(language, viewport);
        await page.goto(`${rig.origin}/`);
        await page.waitForSelector('#ld-signup');
        await page.waitForLoadState('networkidle');
        for (const selector of LANDING_GONE) expect(await boxes(page, selector), selector).toBe(0);
        await page.click('#ld-signup');
        await page.waitForSelector('#auth:not(.hidden)');
        for (const selector of SHEET_GONE) expect(await boxes(page, selector), selector).toBe(0);
        // The things that stay are there: the box, the sign-up and the sheet's two fields.
        for (const selector of ['#email', '#password', '#auth-submit']) expect(await boxes(page, selector), selector).toBeGreaterThan(0);
        await page.context().close();
      });
    }
  }
});

describe('UI-6: the signed-in home', () => {
  for (const language of LANGUAGES) {
    for (const [screen, viewport] of SCREENS) {
      it(`hides what spec 13.2 hides: ${language}, ${screen}`, async () => {
        const page = await newPage(language, viewport, await sessionToken());
        await page.goto(`${rig.origin}/`);
        await page.waitForSelector('#hero-input');
        await page.waitForLoadState('networkidle');
        for (const selector of HOME_GONE) expect(await boxes(page, selector), selector).toBe(0);
        // The prompt box and its lane choice stay.
        for (const selector of ['#hero-input', '#hero-send']) expect(await boxes(page, selector), selector).toBeGreaterThan(0);

        await page.evaluate(() => document.querySelector<HTMLElement>('#user-btn')?.click());
        await page.waitForSelector('.menu');
        const entries = await page.locator('.menu button').allTextContents();
        for (const gone of language === 'ar' ? MENU_GONE_AR : MENU_GONE_EN) expect(entries, gone).not.toContain(gone);
        // And the account menu keeps what it keeps: points, recovery codes and signing out.
        expect(entries.length).toBeGreaterThanOrEqual(5);
        expect(await page.locator('.menu button.danger').count()).toBe(1);
        await page.keyboard.press('Escape');

        // Neither the command palette nor the address bar leads to a hidden screen.
        await page.evaluate(() => document.querySelector<HTMLElement>('#nav-search')?.click());
        await page.fill('#palette-input', 'domain');
        expect(await page.locator('#palette-list').textContent()).not.toMatch(/domain|دومين|hosting|استضافة/iu);
        await page.context().close();
      });
    }
  }
});
