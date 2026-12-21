// A section or a block the merchant hides in the theme editor carries `disabled: true` in its template
// (spec 11.4.1, the same flag Shopify themes use). The engine draws neither it nor its wrapper on any page,
// so hiding in the editor hides in the store; the rest of the page is drawn as before.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeFiles } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 1, dataModule: FAKE });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

async function html(files: Record<string, string>): Promise<string> {
  const result = await pool.render(renderRequest(themeFiles(files)));
  if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
  return result.html;
}

const SECTION = '<p class="s">{{ section.settings.word }}</p>{% for block in section.blocks %}<i>{{ block.settings.t }}</i>{% endfor %}{% schema %}{"name":"S","settings":[{"type":"text","id":"word","label":"W"}],"blocks":[{"type":"b","settings":[{"type":"text","id":"t","label":"T"}]}]}{% endschema %}';

describe('a hidden section or block is not drawn', () => {
  it('leaves out a disabled section and its wrapper, and keeps the others in order', async () => {
    const page = await html({
      'sections/s.liquid': SECTION,
      'templates/index.json': JSON.stringify({
        sections: {
          one: { type: 's', settings: { word: 'first' } },
          two: { type: 's', settings: { word: 'hidden-word' }, disabled: true },
          three: { type: 's', settings: { word: 'third' } },
        },
        order: ['one', 'two', 'three'],
      }),
    });
    expect(page).toContain('first');
    expect(page).toContain('third');
    expect(page).not.toContain('hidden-word');
    expect(page).not.toContain('shopify-section-two');
    expect(page).not.toMatch(/id="[^"]*two"/u);
    expect(page.indexOf('first')).toBeLessThan(page.indexOf('third'));
  });

  it('leaves out a disabled block', async () => {
    const page = await html({
      'sections/s.liquid': SECTION,
      'templates/index.json': JSON.stringify({
        sections: { one: { type: 's', settings: {}, blocks: { a: { type: 'b', settings: { t: 'shown' } }, b: { type: 'b', settings: { t: 'hidden-block' }, disabled: true } }, block_order: ['a', 'b'] } },
        order: ['one'],
      }),
    });
    expect(page).toContain('shown');
    expect(page).not.toContain('hidden-block');
  });
});
