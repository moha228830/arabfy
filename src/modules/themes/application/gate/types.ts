// The theme gate's inputs, ports and intermediate shapes (spec §11.5). The use
// case in run-gate.ts depends only on what is declared here: the renderer, the
// browser and the static checks are all supplied from outside.
import type { Locale } from '../../domain/contract.ts';
import type { GateProblem } from '../../domain/gate-types.ts';
import type { Renderer, ThemeSource } from '../../domain/render-types.ts';
import type { BinaryFile, BinarySniff } from '../../domain/binary-sniff.ts';
import type { ThemeBinaries } from '../../domain/theme-binaries.ts';

export type { BinaryFile, BinarySniff };

/** The theme as the gate sees it: text files as strings, binaries by size and sniffed type. */
export interface GateTheme {
  readonly files: ThemeSource;
  readonly binaries: Readonly<Record<string, BinaryFile>>;
  /** The bytes of the binaries, by the same paths: stored with the version and served to the gate's browser. */
  readonly binaryContents?: ThemeBinaries | undefined;
  /** Paths that are symbolic links in what was pulled from the workshop. Never followed, always refused. */
  readonly symlinks: readonly string[];
  /** Page templates beyond the required seven that pages use, e.g. "page.about". */
  readonly extraTemplates: readonly string[];
}

export interface GateInput extends GateTheme {
  /** When present the theme is also checked against this store's own data. */
  readonly storeId?: string | undefined;
  /** The currently published version's files: the baseline for THM-24. */
  readonly publishedFiles?: ThemeSource | undefined;
  /** The published version's binary files: the baseline's browser needs them as much as the new version's does. */
  readonly publishedBinaries?: ThemeBinaries | undefined;
  /** Run only the publish re-checks (b2, b3, b6): spec §11.4. */
  readonly recheckOnly?: boolean | undefined;
}

export type Dataset = 'sample' | 'store';

/** One page the gate renders: a template and the request that reaches it. */
export interface PageTarget {
  readonly template: string;
  readonly path: string;
  readonly handle: string | undefined;
  readonly query: Readonly<Record<string, string>>;
  /** An add-to-cart on this page must be possible (b7). */
  readonly purchasable?: boolean;
}

export interface RenderedPage {
  readonly dataset: Dataset;
  readonly locale: Locale;
  readonly target: PageTarget;
  readonly html: string;
  readonly queries: number;
  readonly ms: number;
}

/** The static checks. Each reads the theme and returns what is wrong with it. */
export interface StaticChecks {
  b1(theme: GateTheme): readonly GateProblem[];
  b2(theme: GateTheme): readonly GateProblem[];
  b3(theme: GateTheme): readonly GateProblem[];
  b4(theme: GateTheme): readonly GateProblem[];
  b5(theme: GateTheme): readonly GateProblem[];
  b9(theme: GateTheme): readonly GateProblem[];
  /** b10 without rendering: the two locale files have the same keys, and every `t` key exists. */
  b10Keys(theme: GateTheme): readonly GateProblem[];
  /** b10 on the sample-data renders: no Arabic theme text in English pages, no English theme text in Arabic ones. */
  b10Render(theme: GateTheme, sampleRenders: readonly RenderedPage[]): Promise<readonly GateProblem[]>;
}

export interface PageTargets {
  sample(extraTemplates: readonly string[]): readonly PageTarget[];
  /** The store's own pages (a real product handle and so on). */
  store(storeId: string, extraTemplates: readonly string[]): Promise<readonly PageTarget[]>;
}

export interface BrowserPageSpec {
  readonly id: string;
  readonly dataset: Dataset;
  readonly locale: Locale;
  readonly template: string;
  /** Path and query, as requested. */
  readonly path: string;
  readonly html: string;
  readonly purchasable: boolean;
  /** The product a product page is of: its own add-to-cart form is the one that names it, or names none. */
  readonly handle: string | undefined;
}

export interface BrowserRun {
  /** Prefix `asset_url` produces, e.g. "/assets/<version>/". */
  readonly assetPrefix: string;
  readonly pages: readonly BrowserPageSpec[];
  /** Text assets by `assets/<name>` path. */
  readonly files: ThemeSource;
  readonly readBinary: (path: string) => Promise<Uint8Array | undefined>;
  readonly signal: AbortSignal;
}

export type BrowserFindingCode =
  | 'b7.horizontal_scroll'
  | 'b7.broken_image'
  | 'b7.console_error'
  | 'b7.page_error'
  | 'b7.external_request'
  | 'b7.add_to_cart_missing'
  | 'b7.add_to_cart_not_submitted'
  | 'b7.cart_link_missing'
  | 'b7.checkout_form_missing'
  | 'b7.page_not_loaded'
  | 'b8.axe_critical';

export interface BrowserFinding {
  readonly code: BrowserFindingCode;
  readonly pageId: string;
  readonly template: string;
  readonly dataset: Dataset;
  readonly locale: Locale;
  /** Viewport width the finding came from, when it depends on one. */
  readonly width: number | undefined;
  readonly detail: string;
}

export type BrowserOutcome =
  | { readonly available: true; readonly findings: readonly BrowserFinding[]; readonly pagesChecked: number }
  /** The browser did not run. This is never a pass: the gate fails b7 and b8 with the reason. */
  | { readonly available: false; readonly reason: string };

/** b7 and b8: untrusted theme code in a real browser, behind this port. */
export interface BrowserChecks {
  run(request: BrowserRun): Promise<BrowserOutcome>;
  /**
   * Waits for this process's turn to run a browser (only so many run at once), and answers what gives the turn back.
   * The gate asks before its clock is spent on the browser, and does not count the wait as its own time: a server
   * busy with other gates makes a save wait, never fail.
   */
  turn?(): Promise<() => void>;
}

export interface GateOptions {
  /** Per page, warm, after one warm-up (b11). */
  readonly pageRenderMs: number;
  readonly totalMs: number;
  readonly staticCheckMs: number;
  readonly renderCheckMs: number;
  readonly browserCheckMs: number;
}

export interface GateDeps {
  readonly renderer: Renderer;
  readonly checks: StaticChecks;
  readonly browser: BrowserChecks;
  readonly targets: PageTargets;
  /** Binary file contents for the browser; text files come from the input. */
  readonly readBinary?: ((path: string) => Promise<Uint8Array | undefined>) | undefined;
  readonly options?: Partial<GateOptions> | undefined;
  /** Receives measurements (b11 timings) for reports and tests; never changes a result. */
  readonly observe?: ((event: GateObservation) => void) | undefined;
}

export interface GateObservation {
  readonly name: 'b11.timings';
  readonly values: readonly { readonly page: string; readonly ms: number }[];
}
