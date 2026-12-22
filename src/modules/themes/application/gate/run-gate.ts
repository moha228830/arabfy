// The theme gate (spec §11.5): the only way a theme version becomes `passed`.
// It runs the eleven checks over what the workshop produced, in the server,
// never inside the workshop, and returns one typed record with every check, its
// outcome and its messages in both languages.
//
// Order, and what depends on what:
//   b1 b2 b3 b4 b5 b9   static, always
//   b6                  renders every page; skipped when b1, b2 or b3 failed,
//                       because the renderer would refuse the same thing
//   b10                 the static half always; the rendered half needs b6
//   b11                 needs b6
//   b7 b8               need b6, and a browser that really ran
// A check is skipped only for one of those reasons, and says so. A timeout is a
// failure with a stated reason, never a skip.
import { createHash } from 'node:crypto';
import { LIMITS } from '../../domain/contract.ts';
import { CONTRACT_VERSION } from '../../domain/contract.ts';
import { GATE_CHECKS, PUBLISH_RECHECKS, gatePassed, type GateCheckId, type GateCheckResult, type GateOutcome, type GateProblem, type GateResult } from '../../domain/gate-types.ts';
import type { ThemeSource } from '../../domain/render-types.ts';
import type { ThemeBinaries } from '../../domain/theme-binaries.ts';
import { baselineKeys, judgeFindings, runBrowser, type CheckVerdict } from './gate-browser.ts';
import { failureKeys, judgeRenders, measureSpeed, renderPages, type PageRender, type RenderVerdict } from './gate-render.ts';
import { checkTimeout, notRechecked, notRun, skipped, totalTimeout } from './messages.ts';
import type { GateDeps, GateInput, GateOptions, GateTheme, PageTarget, RenderedPage } from './types.ts';

export const GATE_OPTIONS: GateOptions = {
  pageRenderMs: 200,
  totalMs: LIMITS.gateTotalMs,
  staticCheckMs: 20_000,
  renderCheckMs: 60_000,
  browserCheckMs: 90_000,
};

/** A version id that follows the content, so the renderer's per-version caches can never serve another theme's parse. */
export function versionIdOf(files: ThemeSource): string {
  const hash = createHash('sha256');
  for (const path of Object.keys(files).toSorted()) hash.update(`${path}\u0000${files[path] ?? ''}\u0000`);
  return `gate-${hash.digest('hex').slice(0, 20)}`;
}

type Timed<T> = { readonly done: true; readonly value: T } | { readonly done: false; readonly problem: GateProblem };

class Run {
  readonly results = new Map<GateCheckId, GateCheckResult>();
  started = performance.now();
  readonly options: GateOptions;
  readonly recheck: boolean;

  constructor(options: GateOptions, recheck: boolean) {
    this.options = options;
    this.recheck = recheck;
  }

  /** Time the gate spent waiting for something that is not its own work (a browser's turn) is not charged to it. */
  excuse(ms: number): void {
    this.started += Math.max(0, ms);
  }

  remaining(): number {
    return this.options.totalMs - (performance.now() - this.started);
  }

  /** Runs `work` for check `id` within its own limit and the gate's remaining time. */
  async within<T>(id: GateCheckId, limitMs: number, work: (signal: AbortSignal) => Promise<T>): Promise<Timed<T>> {
    const left = this.remaining();
    if (left <= 0) return { done: false, problem: totalTimeout(id, this.options.totalMs) };
    const byTotal = left < limitMs;
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<'expired'>((resolve) => {
      timer = setTimeout(() => resolve('expired'), Math.min(limitMs, left));
    });
    try {
      const outcome = await Promise.race([work(controller.signal).then((value) => ({ value })), expired]);
      if (outcome === 'expired') {
        controller.abort();
        return { done: false, problem: byTotal ? totalTimeout(id, this.options.totalMs) : checkTimeout(id, limitMs) };
      }
      return { done: true, value: outcome.value };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  record(id: GateCheckId, outcome: GateOutcome, problems: readonly GateProblem[], since: number): void {
    this.results.set(id, { id, outcome, problems, ms: Math.max(0, Math.round(performance.now() - since)) });
  }

  outcome(id: GateCheckId): GateOutcome | undefined {
    return this.results.get(id)?.outcome;
  }
}

const failedAmong = (run: Run, ids: readonly GateCheckId[]): GateCheckId[] => ids.filter((id) => run.outcome(id) === 'fail');

export async function runGate(input: GateInput, deps: GateDeps): Promise<GateResult> {
  const options: GateOptions = { ...GATE_OPTIONS, ...deps.options };
  const run = new Run(options, input.recheckOnly === true);
  const theme: GateTheme = { files: input.files, binaries: input.binaries, symlinks: input.symlinks, extraTemplates: input.extraTemplates };
  const wanted = (id: GateCheckId): boolean => !run.recheck || PUBLISH_RECHECKS.includes(id);
  const skip = (id: GateCheckId, why: GateProblem): void => run.record(id, 'skipped', [why], performance.now());

  for (const id of ['b1', 'b2', 'b3', 'b4', 'b5', 'b9'] as const) {
    if (!wanted(id)) {
      skip(id, notRechecked());
      continue;
    }
    const since = performance.now();
    const timed = await run.within(id, options.staticCheckMs, () => Promise.resolve(deps.checks[id](theme)));
    const problems = timed.done ? timed.value : [timed.problem];
    run.record(id, problems.length > 0 ? 'fail' : 'pass', problems, since);
  }

  // b6
  let verdict: RenderVerdict | undefined;
  let publishedStore: Promise<PageRender[]> | undefined;
  const versionId = versionIdOf(input.files);
  const extras = input.extraTemplates;
  let storeTargets: readonly PageTarget[] = [];
  const blockers = failedAmong(run, ['b1', 'b2', 'b3']);
  // A schema the renderer cannot read stops it too; other b4 problems (an undefined setting) render as empty and do not.
  if (run.results.get('b4')?.problems.some((p) => p.code === 'b4.schema_invalid') === true) blockers.push('b4');
  if (blockers.length > 0) {
    skip('b6', skipped({ en: `${blockers.join(', ')} failed, and the renderer would refuse the same thing, so no page was rendered.`, ar: `فشل ${blockers.join('، ')} وسيرفض العارض الشيء نفسه، فلم تُعرض أي صفحة.` }));
  } else {
    const since = performance.now();
    const timed = await run.within('b6', options.renderCheckMs, async (signal) => {
      const sample = await renderPages(deps.renderer, versionId, input.files, 'sample', undefined, deps.targets.sample(extras), signal);
      let store: PageRender[] = [];
      if (input.storeId !== undefined) {
        storeTargets = await deps.targets.store(input.storeId, extras);
        store = await renderPages(deps.renderer, versionId, input.files, 'store', input.storeId, storeTargets, signal);
      }
      const hasStoreFailure = store.some((p) => !p.result.ok && p.result.failure.kind !== 'data');
      if (hasStoreFailure && input.publishedFiles !== undefined && input.storeId !== undefined) {
        publishedStore = renderPages(deps.renderer, versionIdOf(input.publishedFiles), input.publishedFiles, 'store', input.storeId, storeTargets, signal);
      }
      const baseline = publishedStore === undefined ? undefined : failureKeys(await publishedStore);
      return judgeRenders([...sample, ...store], baseline);
    });
    if (timed.done) {
      verdict = timed.value;
      run.record('b6', verdict.outcome, verdict.problems, since);
    } else {
      run.record('b6', 'fail', [timed.problem], since);
    }
  }
  const rendered = verdict !== undefined && verdict.outcome !== 'fail';
  const samplePages: readonly RenderedPage[] = verdict?.pages.filter((p) => p.dataset === 'sample') ?? [];

  // b10
  if (!wanted('b10')) {
    skip('b10', notRechecked());
  } else {
    const since = performance.now();
    const timed = await run.within('b10', options.staticCheckMs, async () => {
      const keys = deps.checks.b10Keys(theme);
      const renders = rendered && verdict?.sampleComplete === true ? await deps.checks.b10Render(theme, samplePages) : undefined;
      return { keys, renders };
    });
    if (!timed.done) run.record('b10', 'fail', [timed.problem], since);
    else {
      const problems = [...timed.value.keys, ...(timed.value.renders ?? [])];
      if (problems.length > 0) run.record('b10', 'fail', problems, since);
      else if (timed.value.renders === undefined) run.record('b10', 'skipped', [skipped({ en: 'its rendered half needs b6 to have rendered the sample pages; the locale files themselves are fine.', ar: 'نصفه المعروض يحتاج أن يعرض ب6 صفحات المثال؛ أما ملفات اللغة نفسها فسليمة.' })], since);
      else run.record('b10', 'pass', [], since);
    }
  }

  // b11
  const needsRender = skipped({ en: 'b6 did not render the pages, so there is nothing to time.', ar: 'لم يعرض ب6 الصفحات فلا شيء يُقاس.' });
  if (!wanted('b11')) skip('b11', notRechecked());
  else if (!rendered || verdict?.sampleComplete !== true) skip('b11', needsRender);
  else {
    const since = performance.now();
    const timed = await run.within('b11', options.renderCheckMs, () => measureSpeed(deps.renderer, versionId, input.files, samplePages, options.pageRenderMs));
    if (!timed.done) run.record('b11', 'fail', [timed.problem], since);
    else {
      deps.observe?.({ name: 'b11.timings', values: timed.value.timings.map((t) => ({ page: t.page, ms: t.ms })) });
      run.record('b11', timed.value.problems.length > 0 ? 'fail' : 'pass', timed.value.problems, since);
    }
  }

  // b7 and b8
  if (!wanted('b7')) {
    skip('b7', notRechecked());
    skip('b8', notRechecked());
  } else if (!rendered || verdict === undefined) {
    const why = skipped({ en: 'b6 did not render the pages, so there is nothing to open in the browser.', ar: 'لم يعرض ب6 الصفحات فلا شيء يُفتح في المتصفح.' });
    skip('b7', why);
    skip('b8', why);
  } else {
    const since = performance.now();
    // A version's own bytes come with it (stored beside its text files); `deps.readBinary` is for what a caller keeps elsewhere, e.g. a directory on disk.
    const fallback = deps.readBinary ?? (() => Promise.resolve(undefined));
    const readerFor = (contents: ThemeBinaries | undefined) => async (path: string): Promise<Uint8Array | undefined> =>
      contents !== undefined && Object.hasOwn(contents, path) ? contents[path] : fallback(path);
    const readBinary = readerFor(input.binaryContents);
    const publishedReadBinary = readerFor(input.publishedBinaries);
    const waitedFrom = performance.now();
    const giveTurnBack = (await deps.browser.turn?.()) ?? (() => undefined);
    run.excuse(performance.now() - waitedFrom);
    const timed = await run.within('b7', options.browserCheckMs, async (signal) => {
      const found = await runBrowser({ browser: deps.browser, versionId, files: input.files, pages: verdict.pages, readBinary, signal });
      const baseline = async (): Promise<ReadonlySet<string> | undefined> => {
        if (input.publishedFiles === undefined || input.storeId === undefined) return undefined;
        publishedStore ??= renderPages(deps.renderer, versionIdOf(input.publishedFiles), input.publishedFiles, 'store', input.storeId, storeTargets, signal);
        const pages = judgeRenders(await publishedStore, undefined).pages;
        if (pages.length === 0) return undefined;
        return baselineKeys(await runBrowser({ browser: deps.browser, versionId: versionIdOf(input.publishedFiles), files: input.publishedFiles, pages, readBinary: publishedReadBinary, signal }));
      };
      return judgeFindings(found, baseline);
    }).finally(giveTurnBack);
    const record = (id: 'b7' | 'b8', v: CheckVerdict): void => run.record(id, v.outcome, v.problems, since);
    if (timed.done) {
      record('b7', timed.value.b7);
      record('b8', timed.value.b8);
    } else {
      const again = (id: GateCheckId): GateProblem => (timed.problem.code === 'gate.total_timeout' ? totalTimeout(id, options.totalMs) : checkTimeout(id, options.browserCheckMs));
      run.record('b7', 'fail', [again('b7')], since);
      run.record('b8', 'fail', [again('b8')], since);
    }
  }

  const checks = GATE_CHECKS.map((id): GateCheckResult => run.results.get(id) ?? { id, outcome: 'fail', problems: [notRun(id)], ms: 0 });
  return { passed: gatePassed(checks), contractVersion: CONTRACT_VERSION, checks, ms: Math.max(1, Math.round(performance.now() - run.started)) };
}

/** True when the gate failed because the server could not do its job (data or browser), not because of the theme. */
export function isInfrastructureFailure(result: GateResult): boolean {
  return result.checks.some((c) => c.outcome === 'fail' && c.problems.some((p) => p.code.startsWith('infra.')));
}
