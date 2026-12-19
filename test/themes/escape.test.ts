// THM-5: theme output is escaped by default. A product title with markup comes
// out as text through every path that can produce HTML (spec §11.3, §11.6).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeWithSection } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);
const SCRIPT = '<script>alert(1)</script>';
const ESCAPED = '&lt;script&gt;alert(1)&lt;/script&gt;';

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 2, dataModule: FAKE });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

async function renderMain(body: string, handle = 'evil'): Promise<string> {
  const result = await pool.render(
    renderRequest(themeWithSection(body), { template: 'product', handle, data: { kind: 'store', storeId: 'xss' } }),
  );
  if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
  return result.html;
}

describe('THM-5: output is escaped on every path', () => {
  it('{{ }} renders markup as text', async () => {
    const html = await renderMain('{{ product.title }}');
    expect(html).toContain(ESCAPED);
    expect(html).not.toContain(SCRIPT);
  });

  it('img_tag escapes the alt text', async () => {
    const html = await renderMain('{{ product.featured_image | image_url: width: 100 | img_tag: product.title }}');
    expect(html).toContain(`alt="${ESCAPED}"`);
    expect(html).not.toContain(SCRIPT);
  });

  it('img_tag cannot be broken out of with a quote in the alt text', async () => {
    const html = await renderMain('{{ product.featured_image | image_url: width: 100 | img_tag: product.title }}', 'quote');
    expect(html).toContain('alt="&quot; onerror=&quot;alert(1)"');
    expect(html).not.toMatch(/alt="" onerror/u);
  });

  it('link_to escapes the link text', async () => {
    const html = await renderMain('{{ product.title | link_to: product.url }}');
    expect(html).toContain(`<a href="/products/evil">${ESCAPED}</a>`);
    expect(html).not.toContain(SCRIPT);
  });

  it('link_to drops a javascript: address', async () => {
    const html = await renderMain("{{ 'x' | link_to: 'javascript:alert(1)' }}");
    expect(html).not.toContain('javascript:');
  });

  it('t interpolation escapes the values', async () => {
    const html = await renderMain("{{ 'greet' | t: name: product.title }}");
    expect(html).toContain(`Hello ${ESCAPED}`);
    expect(html).not.toContain(SCRIPT);
  });

  it('the escape filter is not escaped twice', async () => {
    const html = await renderMain('{{ product.title | escape }}');
    expect(html).toContain(ESCAPED);
    expect(html).not.toContain('&amp;lt;');
  });

  it('a value from a variable and a capture is escaped too', async () => {
    const html = await renderMain('{% assign a = product.title %}{% capture b %}{{ a }}{% endcapture %}{{ a }}{{ b }}');
    expect(html).not.toContain(SCRIPT);
    expect(html.split(ESCAPED).length - 1).toBeGreaterThanOrEqual(2);
  });
});
