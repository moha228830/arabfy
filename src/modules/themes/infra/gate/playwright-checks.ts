// b7 and b8 in a real browser (spec §11.5), behind the BrowserChecks port. Each
// page runs at 390 and 1440 px in its own browser context, served from memory
// on a fixed origin with the storefront CSP; every request that leaves that
// origin is aborted and recorded. Production runs this inside a throwaway
// container with no network but the preview; here, in m1, it runs in the
// `browser` compose service. Either way the page cannot reach anything.
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type ConsoleMessage, type Page } from 'playwright';
import type { BrowserChecks, BrowserFinding, BrowserFindingCode, BrowserOutcome, BrowserPageSpec, BrowserRun } from '../../application/gate/types.ts';
import { GATE_ORIGIN } from './csp.ts';
import { serveGate } from './browser-serve.ts';
import { criticalViolations, readMetrics } from './page-probes.ts';

export interface PlaywrightOptions {
  /** Where the sample media files are. Default: themes/sample-media of this repository. */
  readonly mediaDir?: string;
  /** Pages opened at once. */
  readonly concurrency?: number;
  readonly widths?: readonly number[];
  /** Per page load and per probe. */
  readonly pageTimeoutMs?: number;
}

const DEFAULT_MEDIA = fileURLToPath(new URL('../../../../../themes/sample-media/', import.meta.url));
const DEFAULT_WIDTHS: readonly number[] = [390, 1440];

/** The browser itself could not do its job: not a finding about the theme. */
class BrowserBroke extends Error {}

class Collector {
  private readonly seen = new Set<string>();
  private readonly spec: BrowserPageSpec;
  readonly findings: BrowserFinding[] = [];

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

async function submitAddToCart(page: Page, width: number, found: Collector, forms: number): Promise<void> {
  if (forms === 0) {
    found.add('b7.add_to_cart_missing', width, 'no form posts to /cart/add');
    return;
  }
  const button = page.locator('form[action="/cart/add"] :is(button:not([type]), button[type="submit"], input[type="submit"]):not([disabled])').first();
  try {
    await Promise.all([page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/cart/add', { timeout: 4000 }), button.click({ timeout: 4000 })]);
  } catch (error) {
    found.add('b7.add_to_cart_not_submitted', width, `the form could not be submitted: ${error instanceof Error ? error.message.split('\n')[0] ?? '' : 'error'}`);
  }
}

async function inspect(context: BrowserContext, page: Page, spec: BrowserPageSpec, width: number, found: Collector): Promise<void> {
  const metrics = await readMetrics(page);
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
  if (spec.template === 'product' && spec.purchasable) await submitAddToCart(page, width, found, metrics.addToCartForms);
}

async function checkWidth(browser: Browser, run: BrowserRun, spec: BrowserPageSpec, width: number, options: Required<PlaywrightOptions>, found: Collector): Promise<void> {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', locale: spec.locale });
  try {
    const state = await serveGate(context, { run, mediaDir: options.mediaDir, path: spec.path, html: spec.html });
    const page = await context.newPage();
    page.setDefaultTimeout(options.pageTimeoutMs);
    watch(page, width, found);
    try {
      await page.goto(`${GATE_ORIGIN}${spec.path}`, { waitUntil: 'load', timeout: options.pageTimeoutMs });
      await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
      await inspect(context, page, spec, width, found);
    } catch (error) {
      if (error instanceof BrowserBroke) throw error;
      found.add('b7.page_not_loaded', width, error instanceof Error ? (error.message.split('\n')[0] ?? 'error') : 'error');
    }
    for (const violation of state.violations) found.add('b7.external_request', width, violation);
  } finally {
    await context.close().catch(() => undefined);
  }
}

export function createPlaywrightChecks(given: PlaywrightOptions = {}): BrowserChecks {
  const options: Required<PlaywrightOptions> = { mediaDir: given.mediaDir ?? DEFAULT_MEDIA, concurrency: given.concurrency ?? 4, widths: given.widths ?? DEFAULT_WIDTHS, pageTimeoutMs: given.pageTimeoutMs ?? 15_000 };
  return {
    async run(run: BrowserRun): Promise<BrowserOutcome> {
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
    },
  };
}
