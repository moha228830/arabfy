// The picture of each starter theme on the page's template cards (audit item 20): a real screenshot of the theme's
// home page with the sample store's data, one per language, saved as a small WebP in themes/_previews/<id>/.
//
//   docker compose run --rm browser node tools/themes/make-previews.ts          (writes the files; commit them)
//
// The page is served the way the gate serves it (infra/gate/browser-serve.ts): from memory, on one origin, with the
// theme's own assets, the sample media and the platform fonts, and nothing else reachable. Each file is held to
// MAX_BYTES by lowering the quality until it fits.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';
import type { BrowserRun } from '../../src/modules/themes/application/gate/types.ts';
import { withPreset } from '../../src/modules/themes/application/presets.ts';
import { loadPresets } from '../../src/modules/themes/infra/presets/folder-presets.ts';
import type { Locale } from '../../src/modules/themes/domain/contract.ts';
import { GATE_ORIGIN } from '../../src/modules/themes/infra/gate/csp.ts';
import { serveGate } from '../../src/modules/themes/infra/gate/browser-serve.ts';
import { readThemeDirectory } from '../../src/modules/themes/infra/gate/theme-directory.ts';
import { createRenderPool } from '../../src/modules/themes/infra/render/index.ts';

export const MAX_BYTES = 120 * 1024;
/** What the page's card draws: 960 by 600 (apps/web `exampleShot`). */
export const SHOT = { width: 960, height: 600 } as const;
const VIEWPORT = { width: 1280, height: 800 } as const;
const THEMES = fileURLToPath(new URL('../../themes/', import.meta.url));
const MEDIA = join(THEMES, 'sample-media');
const OUT = join(THEMES, '_previews');

async function encode(png: Buffer): Promise<Buffer> {
  const resized = sharp(png).resize(SHOT.width, SHOT.height, { fit: 'cover', position: 'top' });
  for (let quality = 82; quality >= 30; quality -= 6) {
    const bytes = await resized.clone().webp({ quality, effort: 6 }).toBuffer();
    if (bytes.byteLength <= MAX_BYTES) return bytes;
  }
  throw new Error('a preview does not fit the size limit even at the lowest quality');
}

async function main(): Promise<void> {
  const pool = createRenderPool({ size: 1 });
  await pool.ready();
  const browser = await chromium.launch();
  try {
    // The ready themes a new store is offered are the presets of the base theme: each card is the real render of one.
    const presets = await loadPresets({ themesDir: THEMES });
    const base = await readThemeDirectory(join(THEMES, 'base'));
    for (const starter of presets.list()) {
      const theme = { ...base, files: withPreset(base.files, starter) };
      const versionId = `preview-${starter.id}`;
      for (const locale of ['ar', 'en'] as const satisfies readonly Locale[]) {
        const rendered = await pool.render({ themeVersionId: versionId, files: theme.files, template: 'index', locale, path: '/', query: {}, handle: undefined, data: { kind: 'sample' }, head: `<title>${starter.id}</title>` });
        if (!rendered.ok) throw new Error(`${starter.id}/${locale}: ${JSON.stringify(rendered.failure)}`);
        const run: BrowserRun = { assetPrefix: `/assets/${versionId}/`, pages: [], files: theme.files, readBinary: () => Promise.resolve(undefined), signal: new AbortController().signal };
        const context = await browser.newContext({ viewport: VIEWPORT, serviceWorkers: 'block', locale });
        try {
          await serveGate(context, { run, mediaDir: MEDIA, path: '/', html: rendered.html });
          const page = await context.newPage();
          await page.goto(`${GATE_ORIGIN}/`, { waitUntil: 'load' });
          await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
          const bytes = await encode(await page.screenshot({ type: 'png', clip: { x: 0, y: 0, ...VIEWPORT } }));
          const file = join(OUT, starter.id, `shot-${locale}.webp`);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, bytes);
          console.log(`${starter.id}/${locale}: ${String(bytes.byteLength)} bytes`);
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
    await pool.close();
  }
}

await main();
