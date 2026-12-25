// Shared by the m18 panel browser tests: a merchant who signs up through the real page and makes a store, and the two
// rules every screen is held to (no sideways scroll; no Arabic of the panel's own on an English screen).
import type { Page } from 'playwright';
import { expect } from 'vitest';
import type { PanelRig } from './rig.ts';

/** Signs up through the page, makes a store with this name and returns its id. */
export async function signUpWithStore(page: Page, rig: PanelRig, email: string, storeName: string): Promise<string> {
  await page.goto(`${rig.origin}/`);
  await page.click('#ld-signup');
  await page.waitForSelector('#auth:not(.hidden)');
  await page.fill('#email', email);
  await page.fill('#password', 'correct horse battery');
  await page.click('#auth-submit');
  await page.waitForSelector('#step-codes:not(.hidden)');
  await page.click('#codes-done');
  await page.waitForSelector('#hero-input');
  await page.fill('#hero-input', storeName);
  await page.click('#hero-send');
  await page.waitForURL(/#\/p\//u);
  await page.goto(`${rig.origin}/panel/`);
  await page.getByRole('link', { name: storeName }).click();
  await page.waitForURL(/#\/stores\/[^/]+$/u);
  const id = /#\/stores\/([^/]+)/u.exec(page.url())?.[1] ?? '';
  expect(id).toMatch(/^[0-9a-f-]{36}$/u);
  return id;
}

export async function openPanelAt(page: Page, rig: PanelRig, storeId: string, area: string, language: 'ar' | 'en' = 'ar'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}${area === '' ? '' : `/${area}`}`);
  await page.reload();
  await page.waitForSelector('main h1');
}

export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scroll, 'the screen scrolls sideways').toBeLessThanOrEqual(client ?? 0);
}

/** The panel's own Arabic words left on a screen drawn in English (the merchant's own text is named in `allowed`). */
export async function arabicOfItsOwn(page: Page, allowed: RegExp): Promise<RegExpMatchArray | null> {
  const text = await page.evaluate(() => {
    const copy = document.body.cloneNode(true);
    if (!(copy instanceof HTMLElement)) return '';
    for (const skip of copy.querySelectorAll('[data-language-name], [aria-hidden="true"]')) skip.remove();
    return copy.textContent ?? '';
  });
  return text.replaceAll(allowed, '').match(/[؀-ۿ]+/gu);
}
