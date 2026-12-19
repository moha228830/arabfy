// THM-24: a check that fails on the store's own data and fails the same way
// (same template, same kind of failure) on the published version is a warning
// and does not block. A new failure blocks. A failure on the sample data
// always blocks. Spec §11.5, "a failure that predates the edit".
//
// The data comes from the fake storefront (test/support): its "xss" store has
// two products whose titles are hostile, every other store and the sample have
// the same hundred plain products, so a theme can fail on "xss" alone.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GateInput, BrowserChecks, BrowserFinding, PageTarget, PageTargets } from '../../src/modules/themes/application/gate/types.ts';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { baseTheme, codesOf, edit, failedWithoutBrowser, noBrowser, outcomeOf, prependTo, replaceIn } from './fixtures/gate/helpers.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);

const PAGES: readonly PageTarget[] = [
  { template: 'index', path: '/', handle: undefined, query: {} },
  { template: 'product', path: '/products/evil', handle: 'evil', query: {}, purchasable: true },
  { template: 'collection', path: '/collections/x', handle: 'x', query: {} },
  { template: 'cart', path: '/cart', handle: undefined, query: {} },
  { template: 'page', path: '/pages/about', handle: 'about', query: {} },
  { template: 'search', path: '/search', handle: undefined, query: {} },
  { template: '404', path: '/nope', handle: undefined, query: {} },
];
const targets: PageTargets = { sample: () => PAGES, store: () => Promise.resolve(PAGES) };

let pool: RenderPool;
let base: GateInput;
beforeAll(async () => {
  pool = createRenderPool({ size: 2, dataModule: FAKE });
  await pool.ready();
  base = await baseTheme();
}, 60_000);
afterAll(async () => {
  await pool.close();
});

const deps = (browser: BrowserChecks = noBrowser) => createGateDeps({ renderer: pool, browser, targets });

/** Fails only where a product title has "script" in it: the store "xss", never the sample. */
const FAILS_ON_XSS = "{% for p in collections['x'].products limit: 2 %}{% if p.title contains 'script' %}{% render 'no-such-snippet' %}{% endif %}{% endfor %}";
/** Fails on the sample and every store but "xss": product titles are "Product N" there. */
const FAILS_ON_PLAIN = "{% for p in collections['x'].products limit: 1 %}{% if p.title contains 'Product' %}{% render 'no-such-snippet' %}{% endif %}{% endfor %}";
const manyReads = Array.from({ length: 45 }, (_, i) => `{{ collections['c${i}'].title }}`).join('');
const OVER_BUDGET_ON_XSS = `{% for p in collections['x'].products limit: 2 %}{% if p.title contains 'script' %}${manyReads}{% endif %}{% endfor %}`;

const withDefect = (theme: GateInput, liquid: string): GateInput => prependTo(theme, 'sections/main-collection.liquid', liquid);
const storeTheme = (theme: GateInput): GateInput => edit(theme, { storeId: 'xss' });

describe('THM-24: b6 on the store data', () => {
  it('a failure on the store data that the published version has too is a warning, not a block', async () => {
    const published = withDefect(base, FAILS_ON_XSS);
    const next = edit(withDefect(base, FAILS_ON_XSS), { storeId: 'xss', publishedFiles: published.files });
    const result = await runGate(next, deps());
    expect(outcomeOf(result, 'b6')).toBe('warn');
    expect(codesOf(result, 'b6').every((c) => c.endsWith('.preexisting'))).toBe(true);
    // b10 judges theme text against the real sample store's strings; the fake storefront's are not those.
    expect(failedWithoutBrowser(result).filter((id) => id !== 'b10')).toEqual([]);
  });

  it('the same defect with no published version to blame is a failure', async () => {
    const result = await runGate(storeTheme(withDefect(base, FAILS_ON_XSS)), deps());
    expect(outcomeOf(result, 'b6')).toBe('fail');
    expect(codesOf(result, 'b6')).toContain('b6.render_error');
  });

  it('a new failure stays a failure when the published version was sound', async () => {
    const result = await runGate(edit(withDefect(base, FAILS_ON_XSS), { storeId: 'xss', publishedFiles: base.files }), deps());
    expect(outcomeOf(result, 'b6')).toBe('fail');
  });

  it('a different kind of failure on the same template is new, and blocks', async () => {
    const published = withDefect(base, FAILS_ON_XSS);
    const next = edit(withDefect(base, OVER_BUDGET_ON_XSS), { storeId: 'xss', publishedFiles: published.files });
    const result = await runGate(next, deps());
    expect(outcomeOf(result, 'b6')).toBe('fail');
    expect(codesOf(result, 'b6')).toContain('b6.query_budget');
  });

  it('a failure on the sample data blocks even when the published version fails the same way', async () => {
    const published = withDefect(base, FAILS_ON_PLAIN);
    const next = edit(withDefect(base, FAILS_ON_PLAIN), { storeId: 'other-store', publishedFiles: published.files });
    const result = await runGate(next, deps());
    expect(outcomeOf(result, 'b6')).toBe('fail');
    const sampleProblems = result.checks.find((c) => c.id === 'b6')?.problems.filter((p) => p.message.en.includes('sample')) ?? [];
    expect(sampleProblems.length).toBeGreaterThan(0);
    expect(sampleProblems.every((p) => !p.code.endsWith('.preexisting'))).toBe(true);
  });

  it('with a failure on the sample and one on the store, only the store one is softened', async () => {
    const both = `${FAILS_ON_PLAIN}${FAILS_ON_XSS}`;
    const result = await runGate(edit(withDefect(base, both), { storeId: 'xss', publishedFiles: withDefect(base, both).files }), deps());
    expect(outcomeOf(result, 'b6')).toBe('fail');
  });

  it('a healthy theme on the store data passes', async () => {
    const result = await runGate(storeTheme(base), deps());
    expect(outcomeOf(result, 'b6')).toBe('pass');
  });
});

const finding = (over: Partial<BrowserFinding>): BrowserFinding => ({
  code: 'b7.console_error',
  pageId: 'x',
  template: 'product',
  dataset: 'store',
  locale: 'ar',
  width: 390,
  detail: 'scripted',
  ...over,
});

/** A browser double that reports exactly the findings its script gives for a run, keyed by the theme it was asked about. */
function scripted(script: (call: number) => readonly BrowserFinding[]): BrowserChecks {
  let calls = 0;
  return {
    run: (request) => {
      calls += 1;
      return Promise.resolve({ available: true, findings: script(calls), pagesChecked: request.pages.length });
    },
  };
}

describe('THM-24: b7 on the store data', () => {
  it('a store-data browser failure the published version has too is a warning', async () => {
    const result = await runGate(withPublished(base), deps(scripted(() => [finding({})])));
    expect(outcomeOf(result, 'b7')).toBe('warn');
    expect(codesOf(result, 'b7')).toEqual(['b7.console_error.preexisting']);
  });

  it('asks the browser about the published version only because the new one had a store failure', async () => {
    const calls: number[] = [];
    await runGate(withPublished(base), deps(scripted((call) => (calls.push(call), []))));
    expect(calls).toEqual([1]);
  });

  it('a store-data browser failure that the published version does not have blocks', async () => {
    const result = await runGate(withPublished(base), deps(scripted((call) => (call === 1 ? [finding({})] : []))));
    expect(outcomeOf(result, 'b7')).toBe('fail');
    expect(codesOf(result, 'b7')).toEqual(['b7.console_error']);
  });

  it('a different failure on the same template is new, and blocks', async () => {
    const result = await runGate(withPublished(base), deps(scripted((call) => [finding({ code: call === 1 ? 'b7.page_error' : 'b7.console_error' })])));
    expect(outcomeOf(result, 'b7')).toBe('fail');
  });

  it('a browser failure on the sample data blocks even if the published version has it', async () => {
    const result = await runGate(withPublished(base), deps(scripted(() => [finding({ dataset: 'sample' })])));
    expect(outcomeOf(result, 'b7')).toBe('fail');
    expect(codesOf(result, 'b7')).toEqual(['b7.console_error']);
  });

  it('with no published version to compare with, a store failure blocks', async () => {
    const result = await runGate(edit(base, { storeId: 'xss' }), deps(scripted(() => [finding({})])));
    expect(outcomeOf(result, 'b7')).toBe('fail');
  });
});

/** The new theme on the store "xss", and as published one that differs from it by a comment: a real second theme. */
function withPublished(theme: GateInput): GateInput {
  const published = replaceIn(theme, 'assets/theme.js', "'use strict';", "'use strict'; /* published */");
  return edit(theme, { storeId: 'xss', publishedFiles: published.files });
}
