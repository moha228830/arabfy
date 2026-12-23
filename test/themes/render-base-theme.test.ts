// The base theme (themes/base) must render under the real renderer: every
// required template, with the sample store, in both languages, without error.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOCALES, REQUIRED_TEMPLATES } from '../../src/modules/themes/domain/contract.ts';
import type { ThemeSource } from '../../src/modules/themes/domain/render-types.ts';
import { PRODUCT_SEEDS } from '../../src/modules/themes/infra/data/sample-products.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest } from '../support/fake-storefront.ts';

const ROOT = fileURLToPath(new URL('../../themes/base/', import.meta.url));

async function loadTheme(): Promise<ThemeSource> {
  const files: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && relative(ROOT, path) === 'presets') continue;
      if (entry.isDirectory()) await walk(path);
      else if (/\.(liquid|json)$/u.test(entry.name)) files[relative(ROOT, path).split(sep).join('/')] = await readFile(path, 'utf8');
    }
  }
  await walk(ROOT);
  return files;
}

const firstActive = PRODUCT_SEEDS.find((p) => p.status === 'active')?.handle ?? 'missing';

const CASES: readonly { template: string; handle?: string; path: string; query?: Record<string, string> }[] = [
  { template: 'index', path: '/' },
  { template: 'product', handle: firstActive, path: `/products/${firstActive}` },
  { template: 'collection', handle: 'perfumes', path: '/collections/perfumes' },
  { template: 'collection', handle: 'all', path: '/collections/all', query: { page: '2' } },
  { template: 'cart', path: '/cart' },
  { template: 'page', handle: 'about', path: '/pages/about' },
  { template: 'search', path: '/search', query: { q: 'عود' } },
  { template: 'search', path: '/search' },
  { template: '404', path: '/nope' },
];

let pool: RenderPool;
let theme: ThemeSource;
beforeAll(async () => {
  theme = await loadTheme();
  pool = createRenderPool({ size: 2 });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

describe('the base theme renders under the real renderer', () => {
  it('has every required template', () => {
    for (const name of REQUIRED_TEMPLATES) expect(theme).toHaveProperty([`templates/${name}.json`]);
  });

  for (const locale of LOCALES) {
    for (const c of CASES) {
      it(`${c.template}${c.handle === undefined ? '' : `:${c.handle}`} ${c.query === undefined ? '' : JSON.stringify(c.query)} in ${locale}`.replace(/\s+/gu, ' '), async () => {
        const result = await pool.render(
          renderRequest(theme, { themeVersionId: 'tv_base', template: c.template, handle: c.handle, path: c.path, query: c.query ?? {}, locale, data: { kind: 'sample' } }),
        );
        if (!result.ok) throw new Error(`failed: ${JSON.stringify(result.failure)}`);
        expect(result.html).toContain(`<html lang="${locale}"`);
        expect(result.html).toContain('<main id="main"');
        expect(result.queries).toBeLessThanOrEqual(40);
      });
    }
  }
});
