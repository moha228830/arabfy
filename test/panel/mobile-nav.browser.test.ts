// R7-4: the phone bar of the panel broke «Notifications» into «Notification» and «s» (a label broken inside a word).
// At 320, 360, 390 and 430 px, in both languages, every label of the bar is one line, whole (nothing cut short), and
// every button of it is at least 44 px wide and tall. Run in the `browser` service.
// The functions handed to `evaluate` run in the page, so they cannot be lifted out of it.
// oxlint-disable unicorn/consistent-function-scoping
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPanelRig, type PanelRig } from './rig.ts';

const PASSWORD = 'correct horse battery';

let rig: PanelRig;
let browser: Browser;
let page: Page;
let storeId = '';

beforeAll(async () => {
  rig = await startPanelRig();
  browser = await chromium.launch();
  page = await (await browser.newContext({ locale: 'ar', viewport: { width: 390, height: 800 } })).newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`${rig.origin}/`);
  await page.click('#ld-signup');
  await page.waitForSelector('#auth:not(.hidden)');
  await page.fill('#email', 'mobile-nav@example.com');
  await page.fill('#password', PASSWORD);
  await page.click('#auth-submit');
  await page.waitForSelector('#step-codes:not(.hidden)');
  await page.click('#codes-done');
  await page.waitForSelector('#hero-input');
  await page.fill('#hero-input', 'متجر القائمة');
  await page.click('#hero-send');
  await page.waitForURL(/#\/p\//u);
  await page.goto(`${rig.origin}/panel/`);
  await page.getByRole('link', { name: 'متجر القائمة' }).click();
  await page.waitForURL(/#\/stores\/[^/]+$/u);
  storeId = /#\/stores\/([^/]+)/u.exec(page.url())?.[1] ?? '';
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await rig?.close();
});

interface Cell { readonly text: string; readonly lines: number; readonly cut: boolean; readonly width: number; readonly height: number }

/** Each entry of the bar: its text, how many lines the text takes, whether it is cut, and the size of the control. */
function cellsOf(): Promise<Cell[]> {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('nav.mobile-nav > a, nav.mobile-nav > button')).map((control) => {
    const label = control.querySelector<HTMLElement>('span') ?? control;
    const range = document.createRange();
    range.selectNodeContents(label);
    const tops = new Set(Array.from(range.getClientRects()).map((rect) => Math.round(rect.top)));
    const box = control.getBoundingClientRect();
    return { text: (label.textContent ?? '').trim(), lines: tops.size, cut: label.scrollWidth > label.clientWidth + 1, width: Math.round(box.width), height: Math.round(box.height) };
  }));
}

describe.each(['ar', 'en'] as const)('the phone bar in %s', (language) => {
  it.each([320, 360, 390, 430])('keeps every label whole on one line at %i px, and every control at least 44 px', async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
    await page.goto(`${rig.origin}/panel/#/stores/${storeId}`);
    await page.reload();
    await page.waitForSelector('nav.mobile-nav a');
    const cells = await cellsOf();
    expect(cells).toHaveLength(5);
    for (const cell of cells) {
      expect(cell.lines, `«${cell.text}» takes ${String(cell.lines)} lines`).toBe(1);
      expect(cell.cut, `«${cell.text}» is cut short`).toBe(false);
      expect(cell.width, `«${cell.text}» is ${String(cell.width)} px wide`).toBeGreaterThanOrEqual(44);
      expect(cell.height, `«${cell.text}» is ${String(cell.height)} px tall`).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
  });
});
