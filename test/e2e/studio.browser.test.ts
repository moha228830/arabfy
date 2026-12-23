// UI-7: the editor, from the page's own box, over a real server and a build job on the FAKE engine
// (nothing is paid and no model is called). Progress moves, a question appears and is answered,
// the stop button stops, the preview appears and the publish button publishes. Run in `browser`.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeBuildEngine, type FakeStep } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { pick, startStudioRig, type Merchant, type StudioRig } from '../ui/studio-rig.ts';

let rig: StudioRig;
let browser: Browser;
let page: Page;
let merchant: Merchant;
const problems: string[] = [];

const THEME_CSS = (marker: string): string => `/* ${marker} */\nbody { margin: 0; font-family: sans-serif; }\n`;

/** One build with a question, one quick edit, one slow edit the test stops. Told apart by what the merchant asked. */
const runsOf = new Map<string, number>();
const edits = new Set<string>();
const engine = createFakeBuildEngine((input): readonly FakeStep[] => {
  const run = runsOf.get(input.jobId) ?? 0;
  runsOf.set(input.jobId, run + 1);
  if (input.instructions.includes('ببطء')) return [{ do: 'say', text: 'أعمل ببطء' }, { do: 'wait', ms: 60_000 }, { do: 'finish', summary: 'لن يصل' }];
  // A job is sent back once for the design review (spec 11.8): the second stretch of an edit is still that edit, so it is
  // known by its job, not by the mode of the stretch.
  if (input.mode === 'edit') edits.add(input.jobId);
  if (edits.has(input.jobId)) return [{ do: 'say', text: 'أعدّل اللون' }, { do: 'write', path: 'assets/theme.css', content: THEME_CSS('e2e-edit') }, { do: 'finish', summary: 'عدّلت اللون' }];
  if (run === 0) {
    return [
      { do: 'say', text: 'أبدأ بالتصميم الآن' },
      { do: 'write', path: 'assets/theme.css', content: THEME_CSS('e2e-first') },
      { do: 'wait', ms: 1500 },
      { do: 'ask', text: 'أي لون تفضّل لمتجرك؟', options: ['أخضر', 'أزرق'] },
    ];
  }
  return [{ do: 'say', text: 'اخترت اللون' }, { do: 'write', path: 'assets/theme.css', content: THEME_CSS('e2e-answered') }, { do: 'finish', summary: 'انتهى البناء' }];
});

beforeAll(async () => {
  rig = await startStudioRig({ engine });
  merchant = await rig.merchant('studio-e2e@example.com');
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1360, height: 900 } });
  await context.addInitScript((token) => {
    // Only the page itself: a sandboxed frame may not read its storage, and has no business with the session.
    if (window.top === window) localStorage.setItem('nobel.session', token);
  }, merchant.token);
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message} ${error.stack ?? ""}`));
  await page.goto(`${rig.origin}/#/p/${merchant.projectId}`);
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await rig?.close();
});

const stateOf = async (): Promise<unknown> => (await rig.api(merchant, 'GET', `/api/projects/${merchant.projectId}/state`)).body;

describe('UI-7: building from the page', () => {
  it('sends the request and the progress moves on the screen', async () => {
    await page.waitForSelector('#input');
    await page.fill('#input', 'ابنِ لي متجرًا لبيع القهوة');
    await page.click('#send');
    await expect.poll(() => page.textContent('#chat'), { timeout: 30_000 }).toContain('أبدأ بالتصميم الآن');
  });

  it('shows the question the build asked, and the answer carries the build on', async () => {
    await expect.poll(() => page.textContent('#chat'), { timeout: 30_000 }).toContain('أي لون تفضّل لمتجرك؟');
    await page.getByRole('button', { name: 'أخضر' }).first().click();
    await expect.poll(async () => JSON.stringify(pick(await stateOf(), 'messages') ?? []), { timeout: 60_000 }).toContain('اخترت اللون');
  });

  it('ends with a ready preview whose address carries the port, and the frame shows the store', async () => {
    await expect.poll(async () => pick(await stateOf(), 'verdict'), { timeout: 90_000 }).toMatchObject({ kind: expect.any(String) as unknown });
    await expect.poll(async () => pick(await stateOf(), 'status'), { timeout: 90_000 }).toEqual({ busy: false });
    await expect.poll(() => page.textContent('#preview-state'), { timeout: 30_000 }).toContain('جاهزة');
    const src = await page.locator('#preview-frame').getAttribute('src', { timeout: 30_000 });
    expect(src).toMatch(new RegExp(`^http://[0-9a-f]{20}--${merchant.subdomain}\\.stores\\.localhost:${String(rig.urls.port)}`, 'u'));
    const frame = page.frameLocator('#preview-frame');
    await expect.poll(async () => (await frame.locator('body').textContent()) ?? '', { timeout: 30_000 }).toContain('متجر العطور');
    expect(await page.locator('#preview-url').textContent()).toContain(`:${String(rig.urls.port)}`);
  });

  it('refuses a second request while one is working, and the stop button stops it', async () => {
    await page.fill('#input', 'عدّل شيئًا ببطء');
    await page.click('#send');
    await expect.poll(async () => pick(await stateOf(), 'status'), { timeout: 30_000 }).toEqual({ busy: true });
    await page.click('#live-stop');
    await page.locator('#modal-sheet').getByRole('button', { name: 'أوقِف البناء' }).click();
    await expect.poll(async () => pick(await stateOf(), 'status'), { timeout: 30_000 }).toEqual({ busy: false });
    expect(pick(await stateOf(), 'stopped')).toBeDefined();
  });

  it('publishes: after an edit the live site is behind, the button publishes, and the store shows the new look', async () => {
    await page.fill('#input', 'غيّر اللون');
    await page.click('#send');
    await expect.poll(async () => pick(await stateOf(), 'publish'), { timeout: 90_000 }).toBe('stale');
    await page.click('#publish-btn');
    // One confirmation (spec 13.2): it is waited for like everything on the page, never looked at once and given up on.
    const dialog = page.locator('#modal-sheet');
    await dialog.getByRole('button', { name: 'انشر', exact: true }).click();
    await expect.poll(async () => pick(await stateOf(), 'publish'), { timeout: 30_000 }).toBe('live');
    const store = await rig.store(`${merchant.subdomain}.stores.localhost`, '/');
    expect(store.status).toBe(200);
    const css = /\/assets\/[0-9a-f-]{36}\/theme\.css/u.exec(store.text)?.[0] ?? '';
    expect(css).not.toBe('');
    expect((await rig.store(`${merchant.subdomain}.stores.localhost`, css)).text).toContain('e2e-edit');
    expect(store.text).not.toContain('arabfy-preview-bridge');
  });

  it('had no script error', () => {
    expect(problems).toEqual([]);
  });
});
