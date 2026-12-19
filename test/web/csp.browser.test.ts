// SEC-14 in real Chromium: the page under the policy the server sends loads with no violation and no
// console error, its four inline scripts run, and a script the policy has no hash for is refused.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPageRig, type PageRig } from './rig.ts';

let rig: PageRig;
let browser: Browser;
let page: Page;
const violations: string[] = [];
const errors: string[] = [];

beforeAll(async () => {
  rig = await startPageRig();
  browser = await chromium.launch();
  page = await (await browser.newContext({ locale: 'ar' })).newPage();
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      Reflect.set(window, '__violations', [...(Array.isArray(Reflect.get(window, '__violations')) ? Reflect.get(window, '__violations') : []), `${event.violatedDirective} ${event.blockedURI}`]);
    });
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
    if (/Content Security Policy|Refused to/iu.test(message.text())) violations.push(message.text());
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

describe('SEC-14: the page under its content security policy', () => {
  it('loads with no violation and no console error, and the page has come alive', async () => {
    await page.goto(`${rig.origin}/`);
    await page.waitForSelector('#ld-signup');
    await page.waitForLoadState('networkidle');
    expect(violations).toEqual([]);
    expect(errors).toEqual([]);
    // The module script ran: the sign-up button opens the sheet.
    await page.click('#ld-signup');
    await page.waitForSelector('#auth:not(.hidden)');
    const reported: unknown = await page.evaluate(() => Reflect.get(window, '__violations'));
    expect(reported ?? []).toEqual([]);
  });

  it('refuses an inline script that has no hash in the policy', async () => {
    const ran = await page.evaluate(() => {
      const script = document.createElement('script');
      script.textContent = 'window.__injected = true;';
      document.head.append(script);
      return Reflect.get(window, '__injected') === true;
    });
    expect(ran).toBe(false);
    expect(violations.some((line) => /script-src/u.test(line))).toBe(true);
  });

  it('refuses an inline event handler that has no hash in the policy', async () => {
    const ran = await page.evaluate(() => {
      const button = document.createElement('button');
      button.setAttribute('onclick', 'window.__clicked = true');
      document.body.append(button);
      button.click();
      return Reflect.get(window, '__clicked') === true;
    });
    expect(ran).toBe(false);
  });

  it('refuses a script from another origin', async () => {
    const ran = await page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const script = document.createElement('script');
          script.src = 'http://127.0.0.2:9/x.js';
          script.addEventListener('error', () => resolve(false));
          script.addEventListener('load', () => resolve(true));
          document.head.append(script);
        }),
    );
    expect(ran).toBe(false);
  });
});
