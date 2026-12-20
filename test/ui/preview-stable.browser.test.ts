// UI-11: the preview does not reload under the merchant's hands. Over a long session the frame
// stays on the document it was given: its address, with the origin and the port of the stores'
// host, does not move, one preview token serves the whole session (each /state renews it, spec
// 13.3), and the frame is navigated once. The token's idle time is shortened by configuration so
// that the session is several times longer than it; without the renewal it would rotate.
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { pick, startStudioRig, until, type Merchant, type StudioRig } from './studio-rig.ts';

// The page asks again every two seconds, backing off to sixteen when nothing happens: the idle time is set above that.
const IDLE_MS = 30_000;
const SESSION_MS = 70_000;

let rig: StudioRig;
let browser: Browser;
let page: Page;
let merchant: Merchant;
const navigations: string[] = [];

const engine = createFakeBuildEngine([
  { do: 'say', text: 'أبني' },
  { do: 'write', path: 'assets/theme.css', content: '/* stable */\nbody { margin: 0; }\n' },
  { do: 'finish', summary: 'تم' },
]);

beforeAll(async () => {
  rig = await startStudioRig({ engine, previewIdleMs: IDLE_MS });
  merchant = await rig.merchant('preview-stable@example.com');
  const sent = await rig.api(merchant, 'POST', `/api/projects/${merchant.projectId}/prompt`, { text: 'ابنِ متجرًا' });
  expect(sent.status).toBe(202);
  await until(async () => pick((await rig.api(merchant, 'GET', `/api/projects/${merchant.projectId}/state`)).body, 'preview', 'url'));
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1360, height: 900 } });
  await context.addInitScript((token) => {
    // Only the page itself: a sandboxed frame may not read its storage, and has no business with the session.
    if (window.top === window) localStorage.setItem('nobel.session', token);
  }, merchant.token);
  page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on('framenavigated', (frame: Frame) => {
    if (frame.parentFrame() !== null) navigations.push(frame.url());
  });
  await page.goto(`${rig.origin}/#/p/${merchant.projectId}`);
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await rig?.close();
});

describe('UI-11: a long session on one preview', () => {
  it('mounts the frame on the stores host with the port, and the frame is really there', async () => {
    const src = await page.locator('#preview-frame').getAttribute('src');
    const expected = new RegExp(`^http://[0-9a-f]{20}--${merchant.subdomain}\\.stores\\.localhost:${String(rig.urls.port)}(/|$)`, 'u');
    expect(src).toMatch(expected);
    await expect.poll(async () => (await page.frameLocator('#preview-frame').locator('body').textContent()) ?? '', { timeout: 30_000 }).toContain('متجر العطور');
    // The frame's own origin is the origin the page pinned its messages to.
    const frame = page.frames().find((one) => one.parentFrame() !== null);
    expect(new URL(frame?.url() ?? '').origin).toBe(new URL(src ?? '').origin);
  });

  it('keeps the same frame, address and token for a session more than twice the idle time', async () => {
    const before = await page.locator('#preview-frame').getAttribute('src');
    const mounted = navigations.length;
    expect(mounted).toBeGreaterThan(0);
    await page.waitForTimeout(SESSION_MS);
    expect(SESSION_MS).toBeGreaterThan(2 * IDLE_MS);
    expect(await page.locator('#preview-frame').getAttribute('src')).toBe(before);
    expect(navigations).toHaveLength(mounted);
    expect(await rig.previewTokens(merchant.projectId)).toBe(1);
  }, 150_000);

  it('rotates only when nobody asks for longer than the idle time', async () => {
    await page.close();
    await new Promise((resolve) => setTimeout(resolve, IDLE_MS + 1500));
    const state = (await rig.api(merchant, 'GET', `/api/projects/${merchant.projectId}/state`)).body;
    expect(pick(state, 'preview', 'url')).toBeDefined();
    expect(await rig.previewTokens(merchant.projectId)).toBe(2);
  }, 90_000);
});
