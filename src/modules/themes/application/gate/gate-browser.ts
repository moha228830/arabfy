// b7 (browser) and b8 (accessibility) of the gate (spec §11.5), over the
// BrowserChecks port. The pages that rendered are handed to the browser with
// their assets; what comes back is findings, judged here. THM-24: a finding on
// the store's data that the published version has too is a warning.
import type { GateProblem } from '../../domain/gate-types.ts';
import { browserFinding, browserUnavailable } from './messages.ts';
import type { BrowserChecks, BrowserFinding, BrowserPageSpec, RenderedPage } from './types.ts';
import type { ThemeSource } from '../../domain/render-types.ts';

export interface CheckVerdict {
  readonly outcome: 'pass' | 'warn' | 'fail';
  readonly problems: readonly GateProblem[];
}

export interface BrowserVerdict {
  readonly b7: CheckVerdict;
  readonly b8: CheckVerdict;
}

const withQuery = (path: string, query: Readonly<Record<string, string>>): string => {
  const params = new URLSearchParams(Object.entries(query).toSorted(([a], [b]) => a.localeCompare(b)));
  const text = params.toString();
  return text === '' ? path : `${path}?${text}`;
};

export function browserPages(pages: readonly RenderedPage[]): BrowserPageSpec[] {
  return pages.map((page, index) => ({
    id: `${page.dataset}:${page.target.template}:${page.locale}:${String(index)}`,
    dataset: page.dataset,
    locale: page.locale,
    template: page.target.template,
    path: withQuery(page.target.path, page.target.query),
    html: page.html,
    purchasable: page.target.purchasable === true,
    handle: page.target.handle,
  }));
}

export interface BrowserJob {
  readonly browser: BrowserChecks;
  readonly versionId: string;
  readonly files: ThemeSource;
  readonly pages: readonly RenderedPage[];
  readonly readBinary: (path: string) => Promise<Uint8Array | undefined>;
  readonly signal: AbortSignal;
}

type Findings = { readonly available: true; readonly findings: readonly BrowserFinding[] } | { readonly available: false; readonly reason: string };

export async function runBrowser(job: BrowserJob): Promise<Findings> {
  const outcome = await job.browser.run({ assetPrefix: `/assets/${job.versionId}/`, pages: browserPages(job.pages), files: job.files, readBinary: job.readBinary, signal: job.signal });
  return outcome.available ? { available: true, findings: outcome.findings } : outcome;
}

const keyOf = (f: BrowserFinding): string => `${f.template}|${f.code}`;

/** What the published version's own store pages show: the baseline for THM-24. */
export type Baseline = () => Promise<ReadonlySet<string> | undefined>;

export async function judgeFindings(result: Findings, baseline: Baseline | undefined): Promise<BrowserVerdict> {
  if (!result.available) {
    const problem = browserUnavailable(result.reason);
    return { b7: { outcome: 'fail', problems: [problem] }, b8: { outcome: 'fail', problems: [problem] } };
  }
  const storeFindings = result.findings.filter((f) => f.dataset === 'store');
  const known = storeFindings.length > 0 && baseline !== undefined ? await baseline() : undefined;
  const verdict = (prefix: 'b7' | 'b8'): CheckVerdict => {
    const own = result.findings.filter((f) => f.code.startsWith(`${prefix}.`));
    const problems = own.map((f) => browserFinding(f, f.dataset === 'store' && known?.has(keyOf(f)) === true));
    const blocking = own.some((f) => !(f.dataset === 'store' && known?.has(keyOf(f)) === true));
    return { outcome: blocking ? 'fail' : problems.length > 0 ? 'warn' : 'pass', problems };
  };
  return { b7: verdict('b7'), b8: verdict('b8') };
}

/** The (template, code) pairs found on a run of the published version's store pages. */
export async function baselineKeys(result: Findings): Promise<ReadonlySet<string> | undefined> {
  return result.available ? new Set(result.findings.filter((f) => f.dataset === 'store').map(keyOf)) : undefined;
}
