// R7-3: the sold-out badge of the restaurant theme was white on the merchant's accent (a starter palette's
// saffron #f2b84b): 1.8 to 1, while the gate looks only at axe's critical findings and said nothing. In every ready
// theme, with its own colours and with the lightest palette accents the start form offers, every badge and button on
// the gate's sample pages (a sold-out product, a sale, the cart, the home) reads at 4.5 to 1 or better, at 390 and
// 1440, in both languages. Run in the `browser` service.
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserChecks, BrowserRun } from '../../src/modules/themes/application/gate/types.ts';
import { GATE_ORIGIN } from '../../src/modules/themes/infra/gate/csp.ts';
import { serveGate } from '../../src/modules/themes/infra/gate/browser-serve.ts';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { createRequire } from 'node:module';
import { z } from 'zod';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { readFile } from 'node:fs/promises';
import { browserTestRenderer, edit } from './fixtures/gate/helpers.ts';
import { currentSettings } from './starters-kit.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
/** The theme's own accent, then the lightest accents of the start form's palettes (saffron, blush, mint, cream). */
const ACCENTS: readonly (string | undefined)[] = [undefined, '#f2b84b', '#f2a7c3', '#9fd8b5', '#efe3c8'];
const MIN = 4.5;

const catalog = createFolderCatalog({ dir: THEMES_DIR });
let pool: ReturnType<typeof browserTestRenderer>;
let browser: Browser;
let axeSource = '';

beforeAll(async () => {
  pool = browserTestRenderer();
  browser = await chromium.launch();
  axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await pool.close();
});

/** The pages the gate would open for this theme, captured instead of opened. */
async function samplePages(id: string, accent: string | undefined): Promise<BrowserRun> {
  const theme = await catalog.load(id);
  if (theme === undefined) throw new Error(`no theme ${id}`);
  const settings = currentSettings(theme.files);
  const own: GateInput = { ...theme, storeId: undefined };
  const input = accent === undefined ? own : edit(own, { set: { 'config/settings_data.json': JSON.stringify({ current: { ...settings, color_accent: accent } }) } });
  let captured: BrowserRun | undefined;
  const spy: BrowserChecks = { run: (run) => { captured = run; return Promise.resolve({ available: true, findings: [], pagesChecked: run.pages.length }); } };
  await runGate(input, createGateDeps({ renderer: pool, browser: spy }));
  if (captured === undefined) throw new Error('the gate never reached the browser');
  return captured;
}

const Nodes = z.array(z.object({ html: z.string(), ratio: z.number().nullable() }));

interface Weak { readonly page: string; readonly width: number; readonly html: string; readonly ratio: number | null }

/** Every badge and button of the pages whose text contrast is under the floor. */
async function weakControls(run: BrowserRun, width: number): Promise<Weak[]> {
  const weak: Weak[] = [];
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  try {
    for (const spec of run.pages) {
      const page = await context.newPage();
      await serveGate(context, { run, mediaDir: new URL('../../themes/sample-media/', import.meta.url).pathname, path: spec.path, html: spec.html });
      await page.goto(`${GATE_ORIGIN}${spec.path}`, { waitUntil: 'load' });
      await page.evaluate(axeSource);
      const raw = await page.evaluate(
        "axe.run(document, { runOnly: ['color-contrast'], resultTypes: ['violations'] }).then((r) => JSON.stringify(r.violations.flatMap((v) => v.nodes.map((n) => ({ html: n.html, ratio: n.any[0] && n.any[0].data ? n.any[0].data.contrastRatio : null })))))",
      );
      const found = Nodes.parse(JSON.parse(z.string().parse(raw)));
      for (const node of found) if (/class="[^"]*\b(badge|button)\b/u.test(node.html)) weak.push({ page: spec.id, width, html: node.html.slice(0, 120), ratio: node.ratio });
      await page.close();
    }
  } finally {
    await context.close();
  }
  return weak;
}

describe.each(IDS)('R7-3: the %s theme\'s badges and buttons', (id) => {
  it.each(ACCENTS)('read at 4.5 to 1 or better with the accent %s', async (accent) => {
    const run = await samplePages(id, accent);
    expect(run.pages.length).toBeGreaterThan(0);
    const weak = [...(await weakControls(run, 390)), ...(await weakControls(run, 1440))];
    expect(weak, `controls under ${String(MIN)} to 1`).toEqual([]);
  }, 180_000);
});
