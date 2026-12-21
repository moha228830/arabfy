// After the forms door accepted a contact or newsletter form it sends the browser back with `?form=<kind>&sent=1`.
// The theme may see exactly that and nothing else of the query (docs/spec/theme-liquid.md decision 7), and the
// form tag then says `form.posted_successfully`, so a theme can thank the shopper without a script.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanQuery } from '../../src/modules/themes/application/storefront/routes.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeFiles } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);

describe('the query a theme may see', () => {
  it('keeps «form» and «sent» together, for the two forms the door takes, and drops them otherwise', () => {
    expect(cleanQuery('form=contact&sent=1')).toEqual({ form: 'contact', sent: '1' });
    expect(cleanQuery('sent=1&form=newsletter&utm=x')).toEqual({ form: 'newsletter', sent: '1' });
    for (const bad of ['form=contact', 'sent=1', 'form=evil&sent=1', 'form=contact&sent=2', 'form=contact&sent=true', 'form=<script>&sent=1']) expect(cleanQuery(bad), bad).toEqual({});
    expect(cleanQuery('q=oud&page=2&form=contact&sent=1')).toEqual({ q: 'oud', page: '2', form: 'contact', sent: '1' });
  });
});

describe('form.posted_successfully', () => {
  let pool: RenderPool;
  beforeAll(async () => {
    pool = createRenderPool({ size: 1, dataModule: FAKE });
    await pool.ready();
  });
  afterAll(async () => {
    await pool.close();
  });

  async function posted(type: string, query: Record<string, string>): Promise<string> {
    const files = themeFiles({
      'sections/main.liquid': `{% form '${type}' %}[{{ form.posted_successfully }}]{% endform %}{% schema %}{"name":"S","settings":[]}{% endschema %}`,
    });
    const result = await pool.render(renderRequest(files, { query }));
    if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
    return /\[(true|false)\]/u.exec(result.html)?.[1] ?? 'missing';
  }

  it('is true for the form that was sent, and only for it', async () => {
    expect(await posted('contact', { form: 'contact', sent: '1' })).toBe('true');
    expect(await posted('newsletter', { form: 'newsletter', sent: '1' })).toBe('true');
    expect(await posted('newsletter', { form: 'contact', sent: '1' })).toBe('false');
    expect(await posted('contact', {})).toBe('false');
    expect(await posted('contact', { form: 'contact' })).toBe('false');
    expect(await posted('cart_add', { form: 'contact', sent: '1' })).toBe('false');
  });
});
