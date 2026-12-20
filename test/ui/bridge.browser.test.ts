// UI-8: «حدِّد عنصرًا». The preview carries the bridge, the page's pick button works through it inside
// the page's own frame, and the bridge is not on the published store: no tag in its pages, no file
// at its address, nothing for a visitor's browser to run. Run in `browser`.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { pick, startStudioRig, until, type Merchant, type StudioRig } from './studio-rig.ts';

let rig: StudioRig;
let browser: Browser;
let page: Page;
let merchant: Merchant;

const engine = createFakeBuildEngine([
  { do: 'say', text: 'أبني' },
  { do: 'write', path: 'assets/theme.css', content: '/* bridge */\nbody { margin: 0; }\n' },
  { do: 'finish', summary: 'تم' },
]);

beforeAll(async () => {
  rig = await startStudioRig({ engine });
  merchant = await rig.merchant('bridge@example.com');
  await rig.api(merchant, 'POST', `/api/projects/${merchant.projectId}/prompt`, { text: 'ابنِ متجرًا' });
  await until(async () => pick((await rig.api(merchant, 'GET', `/api/projects/${merchant.projectId}/state`)).body, 'publish') === 'live');
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1360, height: 900 } });
  await context.addInitScript((token) => {
    // Only the page itself: a sandboxed frame may not read its storage, and has no business with the session.
    if (window.top === window) localStorage.setItem('nobel.session', token);
  }, merchant.token);
  page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto(`${rig.origin}/#/p/${merchant.projectId}`);
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await rig?.close();
});

describe('UI-8: the pick button', () => {
  it('is enabled once the preview announces its bridge', async () => {
    await expect.poll(() => page.locator('#mark').isEnabled(), { timeout: 40_000 }).toBe(true);
  });

  it('arms the picker inside the frame, and a click on an element becomes a reference on the next message', async () => {
    await page.click('#mark');
    await expect.poll(() => page.locator('#mark').textContent()).toContain('جارٍ التحديد');
    const frame = page.frameLocator('#preview-frame');
    await frame.locator('body').click({ position: { x: 40, y: 40 } });
    await expect.poll(async () => (await page.locator('#ref-list').textContent())?.trim() ?? '', { timeout: 10_000 }).not.toBe('');
    await expect.poll(() => page.locator('#mark').textContent()).not.toContain('جارٍ التحديد');
  });

  it('is served as a file the page loads, with no inline script in the preview', async () => {
    const frame = page.frames().find((one) => one.parentFrame() !== null);
    const scripts = await frame?.evaluate(() => [...document.scripts].map((script) => ({ src: script.getAttribute('src'), inline: script.textContent?.trim() !== '' && script.getAttribute('src') === null })));
    expect(scripts?.some((script) => script.src?.endsWith('arabfy-preview-bridge.js') === true)).toBe(true);
    expect(scripts?.some((script) => script.inline)).toBe(false);
  });
});

describe('UI-8: the published store', () => {
  it('has no bridge: no tag, no file, and nothing in the visitor\'s browser', async () => {
    const host = `${merchant.subdomain}.stores.localhost`;
    const home = await rig.store(host, '/');
    expect(home.status).toBe(200);
    expect(home.text).not.toContain('arabfy-preview-bridge');
    const version = /\/assets\/([0-9a-f-]{36})\//u.exec(home.text)?.[1] ?? '';
    expect(version).not.toBe('');
    expect((await rig.store(host, `/assets/${version}/arabfy-preview-bridge.js`)).status).toBe(404);
    const visitor = await browser.newPage();
    await visitor.goto(`http://${host}:${String(rig.urls.port)}/`);
    expect(await visitor.evaluate(() => '__nobelBridge' in window)).toBe(false);
    expect(await visitor.evaluate(() => [...document.scripts].some((script) => (script.getAttribute('src') ?? '').includes('bridge')))).toBe(false);
    await visitor.close();
  });
});
