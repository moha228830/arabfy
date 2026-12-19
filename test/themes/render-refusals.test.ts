// The engine accepts only the contract's tags and filters, reads only theme
// snippets from memory, and never reaches a disk path (spec §11.3, §11.6).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RenderFailure } from '../../src/modules/themes/domain/render-types.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeFiles, themeWithSection } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 2, dataModule: FAKE });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

async function failureOf(body: string, extra: Record<string, string> = {}): Promise<RenderFailure> {
  const result = await pool.render(renderRequest(themeWithSection(body, extra)));
  if (result.ok) throw new Error(`expected a failure, got: ${result.html}`);
  return result.failure;
}

function liquidMessage(failure: RenderFailure): string {
  if (failure.kind !== 'liquid') throw new Error(`expected a liquid failure, got ${failure.kind}`);
  return failure.message;
}

describe('tags and filters outside the contract are refused, naming them', () => {
  it.each([['include'], ['layout'], ['block']])('the tag %s', async (tag) => {
    const message = liquidMessage(await failureOf(`{% ${tag} 'x' %}`, { 'snippets/x.liquid': 'x' }));
    expect(message).toContain(tag);
  });

  it.each([['base64_encode'], ['raw'], ['xml_escape'], ['where_exp']])('the filter %s', async (filter) => {
    const message = liquidMessage(await failureOf(`{{ 'a' | ${filter}: 'b' }}`));
    expect(message).toContain(filter);
  });

  it('an unknown tag in a branch that never runs is still refused', async () => {
    const message = liquidMessage(await failureOf('{% if false %}{% include "x" %}{% endif %}'));
    expect(message).toContain('include');
  });

  it('the allowed tags and filters work', async () => {
    const result = await pool.render(
      renderRequest(themeWithSection("{% assign a = 'x' | upcase | append: 'y' %}{% if a == 'Xy' %}{% render 's', v: a %}{% endif %}", { 'snippets/s.liquid': '[{{ v }}]' })),
    );
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.html).toContain('[Xy]');
  });
});

describe('render reads snippets from memory only', () => {
  it.each([
    ['../layout/theme', 'a parent path'],
    ['../../etc/passwd', 'a path out of the theme'],
    ['/etc/passwd', 'an absolute path'],
    ['..\\layout\\theme', 'a backslash path'],
    ['./s', 'a relative path'],
  ])('%s (%s) is refused', async (name) => {
    const message = liquidMessage(await failureOf(`{% render '${name}' %}`, { 'snippets/s.liquid': 'S' }));
    expect(message.length).toBeGreaterThan(0);
  });

  it('a dynamic snippet name is refused', async () => {
    const failure = await failureOf("{% assign n = 's' %}{% render n %}", { 'snippets/s.liquid': 'S' });
    expect(failure.kind).toBe('liquid');
  });

  it('a section file is not reachable through render', async () => {
    const failure = await failureOf("{% render 'main' %}");
    expect(failure.kind).toBe('liquid');
  });

  it('a snippet that renders itself stops at the nesting limit', async () => {
    const message = liquidMessage(await failureOf("{% render 'loop' %}", { 'snippets/loop.liquid': "{% render 'loop' %}" }));
    expect(message).toMatch(/depth|nest/iu);
  });

  it('a snippet cannot see section variables (isolated scope)', async () => {
    const result = await pool.render(
      renderRequest(themeWithSection("{% assign secret = 'S' %}{% render 'p' %}", { 'snippets/p.liquid': '[{{ secret }}]' })),
    );
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.html).toContain('[]');
  });
});

describe('what a theme can read is data, not code', () => {
  it('prototype properties are not reachable', async () => {
    const result = await pool.render(
      renderRequest(themeWithSection('[{{ shop.constructor }}][{{ shop.__proto__ }}][{{ product.constructor.name }}][{{ settings.toString }}]')),
    );
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.html).toContain('[][][][]');
  });

  it('a missing template is its own failure', async () => {
    const files = themeFiles();
    const result = await pool.render(renderRequest(files, { template: 'page.about' }));
    expect(result).toMatchObject({ ok: false, failure: { kind: 'missing_template', template: 'page.about' } });
  });

  it('output beyond the cap fails with output_too_large', async () => {
    const chunk = 'x'.repeat(1000);
    const result = await pool.render(renderRequest(themeWithSection(`{% for i in (1..3000) %}${chunk}{% endfor %}`)));
    expect(result).toMatchObject({ ok: false, failure: { kind: 'output_too_large' } });
  });
});
