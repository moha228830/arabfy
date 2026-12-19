// THM-20 (render half): a template loads only what it reads, in pages, within
// the 40-load budget, and a repeated read costs one load (spec §11.6).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/modules/themes/domain/contract.ts';
import type { RenderResult } from '../../src/modules/themes/domain/render-types.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeWithSection } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 2, dataModule: FAKE });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

function run(body: string, query: Record<string, string> = {}): Promise<RenderResult> {
  return pool.render(renderRequest(themeWithSection(body), { query }));
}

async function html(body: string, query: Record<string, string> = {}): Promise<{ html: string; queries: number }> {
  const result = await run(body, query);
  if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
  return { html: result.html, queries: result.queries };
}

const reads = (n: number): string => Array.from({ length: n }, (_, i) => `{{ collections['c${i}'].title }}`).join('');

const handles = (text: string): string[] => [...text.matchAll(/\[(product-\d+)\]/gu)].map((m) => m[1] ?? '');

describe('THM-20: page-sized data and a bounded number of loads', () => {
  it('collections[x].products inside paginate gets one page of the asked size', async () => {
    const out = await html(
      "{% paginate collections['x'].products by 12 %}{% for p in collections['x'].products %}[{{ p.handle }}]{% endfor %}<{{ paginate.pages }}/{{ paginate.items }}>{% endpaginate %}",
    );
    expect(handles(out.html)).toHaveLength(12);
    expect(out.html).toContain('<9/100>');
    expect(out.queries).toBe(2);
  });

  it('the page query parameter picks the page', async () => {
    const out = await html(
      "{% paginate collections['x'].products by 12 %}{% for p in collections['x'].products %}[{{ p.handle }}]{% endfor %}{{ paginate.current_page }}{% endpaginate %}",
      { page: '2' },
    );
    expect(handles(out.html)[0]).toBe('product-13');
    expect(out.html).toContain('2');
  });

  it('content.branches inside paginate gets a page, and the page size is clamped to 48', async () => {
    const small = await html('{% paginate content.branches by 10 %}{% for e in content.branches %}[{{ e.name }}]{% endfor %}{{ paginate.pages }}{% endpaginate %}');
    expect(small.html.match(/\[Branch/gu)).toHaveLength(10);
    expect(small.html).toContain('6');
    const big = await html('{% paginate content.branches by 500 %}{% for e in content.branches %}[{{ e.name }}]{% endfor %}{% endpaginate %}');
    expect(big.html.match(/\[Branch/gu)).toHaveLength(LIMITS.itemsPerPage);
  });

  it('a list outside paginate is capped at 48 items', async () => {
    const out = await html("{% for p in collections['x'].products %}[{{ p.handle }}]{% endfor %}");
    expect(handles(out.html)).toHaveLength(LIMITS.itemsPerPage);
  });

  it('a bracket lookup and a variable page size work (content[type] by n)', async () => {
    const out = await html("{% assign type = 'branches' %}{% assign n = 7 %}{% paginate content[type] by n %}{% for e in content[type] %}[{{ e.name }}]{% endfor %}{% endpaginate %}");
    expect(out.html.match(/\[Branch/gu)).toHaveLength(7);
  });

  it('repeated reads of the same object count once', async () => {
    const out = await html("{% for i in (1..100) %}{{ collections['x'].title }}{% endfor %}");
    expect(out.queries).toBe(1);
  });

  it('40 distinct loads pass and 41 fail with the budget failure', async () => {
    const ok = await run(reads(LIMITS.queriesPerPage));
    expect(ok).toMatchObject({ ok: true, queries: LIMITS.queriesPerPage });
    const over = await run(reads(LIMITS.queriesPerPage + 1));
    expect(over).toMatchObject({ ok: false, failure: { kind: 'budget', queries: LIMITS.queriesPerPage + 1 } });
  });

  it('an unread object is never loaded', async () => {
    const out = await html('static');
    expect(out.queries).toBe(0);
  });
});
