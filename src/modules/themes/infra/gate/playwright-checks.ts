// b7 and b8 in a real browser (spec §11.5), behind the BrowserChecks port. Each
// page runs at 390 and 1440 px in its own browser context, served from memory
// on a fixed origin with the storefront CSP; every request that leaves that
// origin is aborted and recorded. Production runs this inside a throwaway
// container with no network but the preview; here, in m1, it runs in the
// `browser` compose service. Either way the page cannot reach anything.
import { fileURLToPath } from 'node:url';
import { chromium, errors, type Browser, type BrowserContext, type ConsoleMessage, type Page } from 'playwright';
import type { BrowserChecks, BrowserFinding, BrowserFindingCode, BrowserOutcome, BrowserPageSpec, BrowserRun } from '../../application/gate/types.ts';
import { GATE_ORIGIN } from './csp.ts';
import { serveGate } from './browser-serve.ts';
import { sharedGateSemaphore, type Semaphore } from './semaphore.ts';
import { criticalViolations, FORM_PRODUCT, readMetrics } from './page-probes.ts';

export interface PlaywrightOptions {
  /** Where the sample media files are. Default: themes/sample-media of this repository. */
  readonly mediaDir?: string;
  /** Pages opened at once. */
  readonly concurrency?: number;
  readonly widths?: readonly number[];
  /** Per page load and per probe: an upper bound, not a wait (every wait below ends as soon as its condition holds). */
  readonly pageTimeoutMs?: number;
  /** How long a theme's add-to-cart press may take to post (an upper bound too). A press that never posts costs this twice, once per look, at each width. */
  readonly addToCartMs?: number;
  /** Runs of this process allowed at once. Default: the process-wide semaphore, sized by the machine (`defaultGateBrowserRuns`). */
  readonly semaphore?: Semaphore;
}

const DEFAULT_MEDIA = fileURLToPath(new URL('../../../../../themes/sample-media/', import.meta.url));
const DEFAULT_WIDTHS: readonly number[] = [390, 1440];

/** The browser itself could not do its job: not a finding about the theme. */
class BrowserBroke extends Error {}

class Collector {
  private readonly seen = new Set<string>();
  private readonly spec: BrowserPageSpec;
  readonly findings: BrowserFinding[] = [];
  /** A finding of this collector is a limit of time that ran out, which a busy machine can cause: worth one more look before it counts. */
  timedOut = false;

  constructor(spec: BrowserPageSpec) {
    this.spec = spec;
  }

  add(code: BrowserFindingCode, width: number | undefined, detail: string): void {
    const key = `${code}|${String(width)}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.findings.push({ code, pageId: this.spec.id, template: this.spec.template, dataset: this.spec.dataset, locale: this.spec.locale, width, detail: detail.slice(0, 300) });
  }
}

function watch(page: Page, width: number, found: Collector): void {
  page.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error') found.add('b7.console_error', width, message.text());
  });
  page.on('pageerror', (error) => found.add('b7.page_error', width, error.message));
}

/** How long a theme's own script may take to enable its add-to-cart button before there is none to press. */
const BUTTON_APPEARS_MS = 3000;

async function submitAddToCart(page: Page, width: number, found: Collector, forms: number, boundMs: number, handle: string | undefined): Promise<void> {
  if (forms === 0) {
    found.add('b7.add_to_cart_missing', width, 'no form of this product posts to /cart/add');
    return;
  }
  // The page's own form: the one the engine marked with this product, or one a theme wrote by hand with no mark.
  const own = handle === undefined ? '' : `:is(:not([${FORM_PRODUCT}]), [${FORM_PRODUCT}=${JSON.stringify(handle)}])`;
  const button = page.locator(`form[action="/cart/add"]${own} :is(button:not([type]), button[type="submit"], input[type="submit"]):not([disabled])`).first();
  // A button that is not there is the theme's fault however slow the machine is: said at once, not after the long bound.
  const there = await button.waitFor({ state: 'visible', timeout: BUTTON_APPEARS_MS }).then(() => true, () => false);
  if (!there) {
    found.add('b7.add_to_cart_not_submitted', width, 'the form has no enabled submit button to press');
    return;
  }
  // The request is the condition: this ends the moment the page posts. The bound only says when to give up.
  try {
    await Promise.all([page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/cart/add', { timeout: boundMs }), button.click({ timeout: boundMs })]);
  } catch (error) {
    if (error instanceof errors.TimeoutError) found.timedOut = true;
    found.add('b7.add_to_cart_not_submitted', width, `the form could not be submitted: ${error instanceof Error ? error.message.split('\n')[0] ?? '' : 'error'}`);
  }
}

async function inspect(context: BrowserContext, page: Page, spec: BrowserPageSpec, width: number, found: Collector, addToCartMs: number): Promise<void> {
  const metrics = await readMetrics(page, spec.template === 'product' ? spec.handle : undefined);
  if (metrics.scrollWidth > metrics.clientWidth) found.add('b7.horizontal_scroll', width, `scrollWidth ${String(metrics.scrollWidth)} > clientWidth ${String(metrics.clientWidth)}`);
  if (metrics.brokenImages.length > 0) found.add('b7.broken_image', width, metrics.brokenImages.slice(0, 3).join(', '));
  if ((spec.template === 'index' || spec.template === 'product') && !metrics.cartLink) found.add('b7.cart_link_missing', width, 'no link to /cart on the page');
  if (spec.template === 'cart' && !metrics.checkoutForm) found.add('b7.checkout_form_missing', width, 'no form posts to /checkout');
  let critical: { id: string; help: string; nodes: number }[];
  try {
    critical = await criticalViolations(context, page);
  } catch (error) {
    throw new BrowserBroke(`the accessibility scan could not run: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const violation of critical) found.add('b8.axe_critical', width, `${violation.id}: ${violation.help} (${String(violation.nodes)} element(s))`);
  // Last: submitting leaves the page.
  if (spec.template === 'product' && spec.purchasable) await submitAddToCart(page, width, found, metrics.addToCartForms, addToCartMs, spec.handle);
}

/** One look at a page at one width, with every time bound of the options multiplied by `scale`. The findings are the collector's. */
async function lookAt(browser: Browser, run: BrowserRun, spec: BrowserPageSpec, width: number, options: Required<PlaywrightOptions>, scale: number): Promise<Collector> {
  const found = new Collector(spec);
  const boundMs = options.pageTimeoutMs * scale;
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', locale: spec.locale });
  try {
    const state = await serveGate(context, { run, mediaDir: options.mediaDir, path: spec.path, html: spec.html });
    const page = await context.newPage();
    page.setDefaultTimeout(boundMs);
    watch(page, width, found);
    try {
      await page.goto(`${GATE_ORIGIN}${spec.path}`, { waitUntil: 'load', timeout: boundMs });
      // Settled when the network and the fonts are quiet, whenever that is; an upper bound only, and never a finding.
      await page.waitForLoadState('networkidle', { timeout: SETTLE_MS }).catch(() => undefined);
      await page.evaluate(() => document.fonts.ready.then(() => undefined)).catch(() => undefined);
      await inspect(context, page, spec, width, found, options.addToCartMs * scale);
    } catch (error) {
      if (error instanceof BrowserBroke) throw error;
      if (error instanceof errors.TimeoutError) found.timedOut = true;
      found.add('b7.page_not_loaded', width, error instanceof Error ? (error.message.split('\n')[0] ?? 'error') : 'error');
    }
    for (const violation of state.violations) found.add('b7.external_request', width, violation);
  } finally {
    await context.close().catch(() => undefined);
  }
  return found;
}

/**
 * The second look has half as much time again, not twice: a theme that really hangs costs both looks at both widths, and
 * that must stay inside the browser check's own 90 s (15 + 22.5 s of page load, 10 + 15 s of add-to-cart, at two widths).
 */
const RETRY_SCALE = 1.5;

/** The upper bound on the page going quiet after it loaded. */
const SETTLE_MS = 10_000;

/**
 * A page at a width. A finding that is only a time limit running out (the page did not load, the button did not post
 * in time) is looked at once more, with half as much time again, before it counts: on a busy machine the first look can lose a
 * race that the page would win. A page that is really broken fails the second look the same way, so what the check
 * verifies has not changed; only a loss to the clock is forgiven, and only once.
 */
async function checkWidth(browser: Browser, run: BrowserRun, spec: BrowserPageSpec, width: number, options: Required<PlaywrightOptions>, found: Collector): Promise<void> {
  let seen = await lookAt(browser, run, spec, width, options, 1);
  if (seen.timedOut) seen = await lookAt(browser, run, spec, width, options, RETRY_SCALE);
  for (const finding of seen.findings) found.add(finding.code, finding.width, finding.detail);
}

async function runPages(run: BrowserRun, options: Required<PlaywrightOptions>): Promise<BrowserOutcome> {
  let browser: Browser;
  try {
    browser = await chromium.launch();
  } catch (error) {
    return { available: false, reason: `Chromium did not start: ${error instanceof Error ? (error.message.split('\n')[0] ?? 'error') : 'error'}` };
  }
  const stop = (): void => void browser.close().catch(() => undefined);
  run.signal.addEventListener('abort', stop, { once: true });
  const findings: BrowserFinding[] = [];
  const queue = [...run.pages];
  const state: { broke: string | undefined } = { broke: undefined };
  const worker = async (): Promise<void> => {
    for (let spec = queue.shift(); spec !== undefined && state.broke === undefined; spec = queue.shift()) {
      const found = new Collector(spec);
      for (const width of options.widths) await checkWidth(browser, run, spec, width, options, found);
      findings.push(...found.findings);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(options.concurrency, run.pages.length) }, () => worker().catch((error: unknown) => {
      state.broke = error instanceof BrowserBroke ? error.message : `the browser failed: ${error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error)}`;
    })));
  } finally {
    run.signal.removeEventListener('abort', stop);
    await browser.close().catch(() => undefined);
  }
  return state.broke === undefined ? { available: true, findings, pagesChecked: run.pages.length } : { available: false, reason: state.broke };
}

export function createPlaywrightChecks(given: PlaywrightOptions = {}): BrowserChecks {
  const options: Required<PlaywrightOptions> = {
    mediaDir: given.mediaDir ?? DEFAULT_MEDIA,
    // Pages of one run open at once: the process-wide semaphore bounds the runs, this bounds the pages within one.
    concurrency: given.concurrency ?? 3,
    widths: given.widths ?? DEFAULT_WIDTHS,
    pageTimeoutMs: given.pageTimeoutMs ?? 15_000,
    addToCartMs: given.addToCartMs ?? 10_000,
    semaphore: given.semaphore ?? sharedGateSemaphore(),
  };
  // The gate takes its turn (`turn`) before it starts its clock on the browser and gives it back when b7 and b8 are done.
  return { run: (run) => runPages(run, options), turn: () => options.semaphore.acquire() };
}
