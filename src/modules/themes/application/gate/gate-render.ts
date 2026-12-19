// b6 (rendering) and b11 (speed) of the gate (spec §11.5), over the Renderer
// port: every required template and each extra page template, in both
// languages, on the sample data and on the store's own data. THM-24: a store
// failure the published version has too is softened to a warning.
import { LOCALES, type Locale } from '../../domain/contract.ts';
import type { GateProblem } from '../../domain/gate-types.ts';
import type { DataSourceRef, RenderFailure, RenderResult, Renderer, ThemeSource } from '../../domain/render-types.ts';
import { dataUnavailable, renderFailure, slowPage, type PageLabel } from './messages.ts';
import type { Dataset, PageTarget, RenderedPage } from './types.ts';

/** `content_for_header` is the engine's, never the theme's (§11.3); the gate stands in for it. */
const HEAD = '<title>Gate</title><meta name="description" content="gate">';

export interface PageRender {
  readonly dataset: Dataset;
  readonly locale: Locale;
  readonly target: PageTarget;
  readonly result: RenderResult;
}

export function request(versionId: string, files: ThemeSource, dataset: Dataset, storeId: string | undefined, locale: Locale, target: PageTarget): Parameters<Renderer['render']>[0] {
  const data: DataSourceRef = dataset === 'store' && storeId !== undefined ? { kind: 'store', storeId } : { kind: 'sample' };
  return { themeVersionId: versionId, files, template: target.template, locale, path: target.path, query: target.query, handle: target.handle, data, head: HEAD };
}

/** One after another: the pool queues a request for only so long, and the pages of one theme share its caches. */
export async function renderPages(
  renderer: Renderer,
  versionId: string,
  files: ThemeSource,
  dataset: Dataset,
  storeId: string | undefined,
  targets: readonly PageTarget[],
  signal?: AbortSignal,
): Promise<PageRender[]> {
  const out: PageRender[] = [];
  for (const target of targets) {
    for (const locale of LOCALES) {
      if (signal?.aborted === true) return out;
      out.push({ dataset, locale, target, result: await renderer.render(request(versionId, files, dataset, storeId, locale, target)) });
    }
  }
  return out;
}

const labelOf = (page: PageRender): PageLabel => ({ template: page.target.template, locale: page.locale, dataset: page.dataset });
const keyOf = (template: string, failure: RenderFailure): string => `${template}|${failure.kind}`;

/** The (template, kind) pairs that fail on the store's data, for THM-24; data failures are nobody's baseline. */
export function failureKeys(renders: readonly PageRender[]): Set<string> {
  const keys = new Set<string>();
  for (const page of renders) {
    if (!page.result.ok && page.result.failure.kind !== 'data') keys.add(keyOf(page.target.template, page.result.failure));
  }
  return keys;
}

export interface RenderVerdict {
  readonly outcome: 'pass' | 'warn' | 'fail';
  readonly problems: readonly GateProblem[];
  readonly infrastructure: boolean;
  /** The pages that rendered, ready for the browser and for b10. */
  readonly pages: readonly RenderedPage[];
  /** Every sample page rendered. */
  readonly sampleComplete: boolean;
}

export function judgeRenders(renders: readonly PageRender[], baseline: ReadonlySet<string> | undefined): RenderVerdict {
  const problems: GateProblem[] = [];
  const pages: RenderedPage[] = [];
  let infrastructure = false;
  let blocking = false;
  let sampleComplete = true;
  for (const page of renders) {
    const { result } = page;
    if (result.ok) {
      pages.push({ dataset: page.dataset, locale: page.locale, target: page.target, html: result.html, queries: result.queries, ms: result.ms });
      continue;
    }
    if (page.dataset === 'sample') sampleComplete = false;
    if (result.failure.kind === 'data') {
      if (!infrastructure) problems.push(dataUnavailable(labelOf(page), result.failure.message));
      infrastructure = true;
      blocking = true;
      continue;
    }
    const preexisting = page.dataset === 'store' && baseline?.has(keyOf(page.target.template, result.failure)) === true;
    if (!preexisting) blocking = true;
    problems.push(renderFailure(labelOf(page), result.failure, preexisting));
  }
  const outcome = blocking ? 'fail' : problems.length > 0 ? 'warn' : 'pass';
  return { outcome, problems, infrastructure, pages, sampleComplete };
}

export interface PageTiming {
  readonly page: string;
  readonly ms: number;
}

/**
 * b11: each sample page's warm render time. By now b6 has rendered every page
 * on every worker, which is the warm-up; a page is then rendered three more
 * times and its best time counts, so a stray pause of the machine is not the
 * theme's slowness. Time is wall time around the call: what a visitor waits.
 */
export async function measureSpeed(
  renderer: Renderer,
  versionId: string,
  files: ThemeSource,
  pages: readonly RenderedPage[],
  limitMs: number,
): Promise<{ problems: GateProblem[]; timings: PageTiming[] }> {
  const problems: GateProblem[] = [];
  const timings: PageTiming[] = [];
  for (const page of pages.filter((p) => p.dataset === 'sample')) {
    let best = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 3; run += 1) {
      const started = performance.now();
      const result = await renderer.render(request(versionId, files, 'sample', undefined, page.locale, page.target));
      if (result.ok) best = Math.min(best, performance.now() - started);
    }
    if (!Number.isFinite(best)) continue;
    timings.push({ page: `${page.target.path}:${page.locale}`, ms: best });
    if (best > limitMs) problems.push(slowPage({ template: page.target.template, locale: page.locale, dataset: 'sample' }, best, limitMs));
  }
  return { problems, timings };
}
