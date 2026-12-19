// How the gate runs: which pages it renders, when a check is skipped and why,
// what a failure of the infrastructure looks like, and the timeouts. A fake
// renderer and fake browsers stand in for the real ones, so each test sets
// the one condition it is about.
import { describe, expect, it } from 'vitest';
import { LOCALES, REQUIRED_TEMPLATES } from '../../src/modules/themes/domain/contract.ts';
import type { GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import type { RenderRequest, RenderResult, Renderer } from '../../src/modules/themes/domain/render-types.ts';
import type { BrowserChecks } from '../../src/modules/themes/application/gate/types.ts';
import { createGateDeps, isInfrastructureFailure, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { baseTheme, codesOf, edit, failed, noBrowser, outcomeOf, prependTo } from './fixtures/gate/helpers.ts';

const OK_HTML = '<!doctype html><html><body><main>ok</main></body></html>';

function fakeRenderer(answer: (request: RenderRequest) => Promise<RenderResult> | RenderResult): Renderer & { requests: RenderRequest[] } {
  const requests: RenderRequest[] = [];
  return {
    requests,
    render: (request) => {
      requests.push(request);
      return Promise.resolve(answer(request));
    },
    close: () => Promise.resolve(),
  };
}

const ok = (): RenderResult => ({ ok: true, html: OK_HTML, queries: 3, ms: 2 });
const noOptions = undefined;

describe('which pages the gate renders (b6)', () => {
  it('renders every required template in both languages on the sample data', async () => {
    const renderer = fakeRenderer(ok);
    await runGate(await baseTheme(), createGateDeps({ renderer, browser: noBrowser }));
    const sample = renderer.requests.filter((r) => r.data.kind === 'sample');
    for (const template of REQUIRED_TEMPLATES) {
      for (const locale of LOCALES) {
        expect(sample.some((r) => r.template === template && r.locale === locale), `${template} ${locale}`).toBe(true);
      }
    }
    expect(renderer.requests.every((r) => r.head.length > 0)).toBe(true);
  });

  it('renders an extra page template the theme uses', async () => {
    const renderer = fakeRenderer(ok);
    const theme = edit(await baseTheme(), { set: { 'templates/page.about.json': (await baseTheme()).files['templates/page.json'] ?? '' }, extraTemplates: ['page.about'] });
    await runGate(theme, createGateDeps({ renderer, browser: noBrowser }));
    expect(renderer.requests.some((r) => r.template === 'page.about' && r.locale === 'ar')).toBe(true);
    expect(renderer.requests.some((r) => r.template === 'page.about' && r.locale === 'en')).toBe(true);
  });

  it('adds the store data only when a store is given', async () => {
    const without = fakeRenderer(ok);
    await runGate(await baseTheme(), createGateDeps({ renderer: without, browser: noBrowser }));
    expect(without.requests.some((r) => r.data.kind === 'store')).toBe(false);

    const withStore = fakeRenderer(ok);
    await runGate(edit(await baseTheme(), { storeId: 'store-1' }), createGateDeps({ renderer: withStore, browser: noBrowser }));
    const stores = withStore.requests.filter((r) => r.data.kind === 'store');
    expect(stores.length).toBeGreaterThan(0);
    expect(stores.every((r) => r.data.kind === 'store' && r.data.storeId === 'store-1')).toBe(true);
  });
});

describe('failures of the infrastructure are not the theme\'s fault', () => {
  it('a data failure fails the gate with an infrastructure reason that does not blame the theme', async () => {
    const renderer = fakeRenderer(() => ({ ok: false, failure: { kind: 'data', message: 'connection refused' }, ms: 1 }));
    const result = await runGate(await baseTheme(), createGateDeps({ renderer, browser: noBrowser }));
    expect(outcomeOf(result, 'b6')).toBe('fail');
    expect(codesOf(result, 'b6')).toEqual(['infra.data_unavailable']);
    const message = result.checks.find((c) => c.id === 'b6')?.problems[0]?.message;
    expect(message?.en).toMatch(/not (a problem with|caused by) the theme/iu);
    expect(message?.en).toContain('connection refused');
    expect(result.passed).toBe(false);
    expect(isInfrastructureFailure(result)).toBe(true);
    expect(outcomeOf(result, 'b11')).toBe('skipped');
  });

  it('a theme problem is not an infrastructure failure', async () => {
    const renderer = fakeRenderer(() => ({ ok: false, failure: { kind: 'liquid', message: 'oops', file: 'sections/x.liquid' }, ms: 1 }));
    const result = await runGate(await baseTheme(), createGateDeps({ renderer, browser: noBrowser }));
    expect(codesOf(result, 'b6')).toContain('b6.render_error');
    expect(isInfrastructureFailure(result)).toBe(false);
  });

  it('a render timeout and an over-budget page each name the template, the language and the data set', async () => {
    const renderer = fakeRenderer((r) =>
      r.template === 'cart' ? { ok: false, failure: { kind: 'timeout' }, ms: 2000 } : r.template === 'search' ? { ok: false, failure: { kind: 'budget', queries: 41 }, ms: 5 } : ok(),
    );
    const result = await runGate(await baseTheme(), createGateDeps({ renderer, browser: noBrowser }));
    const b6 = result.checks.find((c) => c.id === 'b6')?.problems ?? [];
    const timeout = b6.find((p) => p.code === 'b6.render_timeout');
    expect(timeout?.message.en).toMatch(/cart/u);
    expect(timeout?.message.en).toMatch(/\bar\b|\ben\b/u);
    expect(timeout?.message.en).toMatch(/sample/u);
    expect(b6.some((p) => p.code === 'b6.query_budget' && /41/u.test(p.message.en))).toBe(true);
  });
});

describe('skipping is only for what an earlier failure makes impossible', () => {
  it('a Liquid syntax error skips b6, b11, b7 and b8, and says why', async () => {
    const renderer = fakeRenderer(ok);
    const result = await runGate(prependTo(await baseTheme(), 'sections/hero.liquid', '{% if x %}'), createGateDeps({ renderer, browser: noBrowser }));
    expect(failed(result)).toEqual(['b2']);
    for (const id of ['b6', 'b11', 'b7', 'b8'] as const) {
      expect(outcomeOf(result, id), id).toBe('skipped');
      expect(codesOf(result, id), id).toEqual(['gate.skipped']);
    }
    const why = result.checks.find((c) => c.id === 'b6')?.problems[0]?.message;
    expect(why?.en).toMatch(/b2/u);
    expect(why?.ar).toMatch(/b2/u);
    expect(renderer.requests).toEqual([]);
  });

  it('never turns a missing browser into a pass or a skip', async () => {
    const result = await runGate(await baseTheme(), createGateDeps({ renderer: fakeRenderer(ok), browser: noBrowser }));
    expect(outcomeOf(result, 'b7')).toBe('fail');
    expect(outcomeOf(result, 'b8')).toBe('fail');
    expect(result.passed).toBe(false);
  });

  it('does not start the browser when the pages did not render', async () => {
    let started = false;
    const browser: BrowserChecks = {
      run: () => {
        started = true;
        return Promise.resolve({ available: true, findings: [], pagesChecked: 0 });
      },
    };
    const renderer = fakeRenderer(() => ({ ok: false, failure: { kind: 'liquid', message: 'x', file: undefined }, ms: 1 }));
    const result = await runGate(await baseTheme(), createGateDeps({ renderer, browser }));
    expect(started).toBe(false);
    expect(outcomeOf(result, 'b7')).toBe('skipped');
  });
});

describe('publish re-check (spec 11.4)', () => {
  it('runs only b2, b3 and b6, and skips the other checks by name', async () => {
    let started = false;
    const browser: BrowserChecks = {
      run: () => {
        started = true;
        return Promise.resolve({ available: true, findings: [], pagesChecked: 0 });
      },
    };
    const theme = edit(await baseTheme(), {});
    const result = await runGate({ ...theme, recheckOnly: true }, createGateDeps({ renderer: fakeRenderer(ok), browser }));
    expect(result.checks.map((c) => c.id)).toHaveLength(11);
    for (const id of ['b2', 'b3', 'b6'] as const) expect(outcomeOf(result, id), id).toBe('pass');
    for (const id of ['b1', 'b4', 'b5', 'b7', 'b8', 'b9', 'b10', 'b11'] as const) {
      expect(outcomeOf(result, id), id).toBe('skipped');
      expect(codesOf(result, id), id).toEqual(['gate.not_rechecked']);
    }
    expect(result.passed).toBe(true);
    expect(started).toBe(false);
  });

  it('fails when a re-checked check fails', async () => {
    const theme = prependTo(await baseTheme(), 'sections/hero.liquid', "{% include 'icon' %}");
    const result = await runGate({ ...theme, recheckOnly: true }, createGateDeps({ renderer: fakeRenderer(ok), browser: noBrowser }));
    expect(failed(result)).toEqual(['b3']);
    expect(result.passed).toBe(false);
  });
});

describe('timeouts end in a failure with a stated reason', () => {
  it('a browser that never answers fails b7 and b8 after the per-check timeout', async () => {
    const browser: BrowserChecks = { run: () => new Promise(() => undefined) };
    const result = await runGate(await baseTheme(), createGateDeps({ renderer: fakeRenderer(ok), browser, options: { browserCheckMs: 150 } }));
    for (const id of ['b7', 'b8'] as const) {
      expect(outcomeOf(result, id), id).toBe('fail');
      expect(codesOf(result, id), id).toEqual(['gate.check_timeout']);
    }
  });

  it('a renderer that never answers fails b6 after its timeout, and the gate still returns', async () => {
    const renderer = fakeRenderer(() => new Promise<RenderResult>(() => undefined));
    const result = await runGate(await baseTheme(), createGateDeps({ renderer, browser: noBrowser, options: { renderCheckMs: 150 } }));
    expect(outcomeOf(result, 'b6')).toBe('fail');
    expect(codesOf(result, 'b6')).toEqual(['gate.check_timeout']);
    expect(result.checks).toHaveLength(11);
  });

  it('the total timeout fails what has not run yet, and every check is still reported', async () => {
    const renderer = fakeRenderer(() => new Promise<RenderResult>(() => undefined));
    const started = Date.now();
    const result: GateResult = await runGate(await baseTheme(), createGateDeps({ renderer, browser: noBrowser, options: { totalMs: 300, renderCheckMs: 60_000 } }));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.checks).toHaveLength(11);
    expect(codesOf(result, 'b6')).toEqual(['gate.total_timeout']);
    expect(result.passed).toBe(false);
  });
});

describe('the gate speaks both languages', () => {
  it('every problem of a broken theme has an Arabic and an English message', async () => {
    const theme = prependTo(await baseTheme(), 'sections/hero.liquid', "<script>1</script>{% include 'x' %}{{ section.settings.q }}");
    const result = await runGate(theme, createGateDeps({ renderer: fakeRenderer(ok), browser: noBrowser, options: noOptions }));
    const problems = result.checks.flatMap((c) => c.problems);
    expect(problems.length).toBeGreaterThan(3);
    for (const p of problems) {
      expect(p.message.en.length, p.code).toBeGreaterThan(5);
      expect(p.message.ar, p.code).toMatch(/[؀-ۿ]/u);
    }
  });
});
