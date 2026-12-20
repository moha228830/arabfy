// The body of a page the AI wrote (`upsert_pages`, spec 12.5) is plain text. Every
// ready theme shows it escaped, with each blank-line-separated block as a
// paragraph and a single line break kept inside it: no markup from the AI reaches
// the page as markup.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest } from '../support/fake-storefront.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const FRESH = new URL('../support/fresh-storefront.ts', import.meta.url);
const catalog = createFolderCatalog({ dir: THEMES_DIR });

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 2, dataModule: FRESH });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

describe.each(IDS)('the %s theme shows a page body', (id) => {
  it('escaped, as one paragraph for each block and a line break inside a block', async () => {
    const files = (await catalog.load(id))?.files ?? {};
    const result = await pool.render(renderRequest(files, { template: 'page', handle: 'about', path: '/pages/about', locale: 'en', data: { kind: 'store', storeId: 'fresh-3' } }));
    if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
    const html = result.html;
    expect(html).not.toContain('<script>alert(1)');
    expect(html).not.toContain('<b>paragraph');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    const paragraphs = [...html.matchAll(/<div class="rte rte--paragraphs">([\s\S]*?)<\/div>/gu)].flatMap((m) => [...(m[1] ?? '').matchAll(/<p>([\s\S]*?)<\/p>/gu)].map((p) => p[1] ?? ''));
    expect(paragraphs).toHaveLength(3);
    expect(paragraphs[0]).toBe('We start &lt;script&gt;alert(1)&lt;/script&gt; early.');
    expect(paragraphs[1]).toBe('Second &lt;b&gt;paragraph&lt;/b&gt; &amp; more<br />\nsame paragraph, next line.');
    expect(paragraphs[2]).toBe('Third paragraph.');
  });
});
