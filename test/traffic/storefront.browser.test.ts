// The beacon in real Chromium against the real program (spec 18.11, TRF-16): the script runs under the store's strict
// content security policy, sends one hit per page, and a page with scripting off reads the same.
import { chromium, type Browser, type BrowserContext } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootProgram, type Program, type Shop } from '../security/program-kit.ts';
import { BROWSER } from './kit.ts';

let program: Program;
let shop: Shop;
let browser: Browser;
const problems: string[] = [];

beforeAll(async () => {
  program = await bootProgram({ scheme: 'http' });
  shop = await program.shop();
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  await program.stop();
});

const address = (path: string): string => `http://${shop.host}:${String(program.storefrontPort)}${path}`;
const hits = async (): Promise<{ page: string }[]> => (await program.td.admin.query<{ page: string }>('SELECT page FROM traffic_hits WHERE store_id = $1 ORDER BY at', [shop.storeId])).rows;

/** The browser's own name says "HeadlessChrome", which is counted as the bot it is: a shopper's browser is named here. */
async function visitor(javaScriptEnabled: boolean): Promise<BrowserContext> {
  const context = await browser.newContext({ userAgent: BROWSER, javaScriptEnabled });
  context.on('console', (message) => {
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(message.text());
  });
  context.on('weberror', (error) => problems.push(error.error().message));
  return context;
}

/** What a shopper reads on the home page, with or without scripting. */
async function read(scripting: boolean): Promise<string> {
  const context = await visitor(scripting);
  const page = await context.newPage();
  await page.goto(address('/'), { waitUntil: 'load' });
  const text = await page.locator('body').innerText();
  await context.close();
  return text;
}

describe('the beacon in a browser (TRF-16)', () => {
  it('sends one hit for each page, under the strict policy, with no refusal', async () => {
    const context = await visitor(true);
    const page = await context.newPage();
    const response = await page.goto(address('/'));
    const scripts = (response?.headers()['content-security-policy'] ?? '').split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src '));
    expect(scripts).toContain("'self'");
    expect(scripts).not.toContain('unsafe-inline');
    await expect.poll(hits).toEqual([{ page: 'home' }]);
    await page.goto(address('/cart'));
    await expect.poll(hits).toEqual([{ page: 'home' }, { page: 'cart' }]);
    expect(problems).toEqual([]);
    await context.close();
  });

  it('leaves the page as it is when scripting is off, and counts nothing', async () => {
    const before = (await hits()).length;
    const without = await read(false);
    expect((await hits()).length).toBe(before);
    expect(without.length).toBeGreaterThan(0);
    expect(await read(true)).toBe(without);
  });
});
