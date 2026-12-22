// The model's eyes (spec 11.8, DSN-8): the workshop's theme drawn on the store's real data (the job's own drafts
// included) by the gate's own renderer, opened in the gate's own browser path (the same in-memory origin, the same
// CSP, nothing reaching out), and photographed: the home page and the first product page, at a desktop and a phone
// width. Small on purpose: four pictures are read by a model on every later turn of the job, so each is a JPEG of
// a reduced size and capped at two screens of height. Saves nothing and changes nothing.
//
// It takes a turn on the same semaphore as the gate's browser runs, so looks and gates never pile up.
import { chromium, type Browser } from 'playwright';
import { fileURLToPath } from 'node:url';
import { LOCALES, type Locale } from '../../domain/contract.ts';
import type { DataSourceRef, RenderFailure, Renderer, ThemeSource } from '../../domain/render-types.ts';
import type { ThemeBinaries } from '../../domain/theme-binaries.ts';
import { versionIdOf } from '../../application/gate/run-gate.ts';
import { request } from '../../application/gate/gate-render.ts';
import type { BrowserRun } from '../../application/gate/types.ts';
import { openStorefrontData, type OpenedStorefront } from '../data/open.ts';
import { serveGate, type ServeMedia } from './browser-serve.ts';
import { GATE_CSP, GATE_ORIGIN } from './csp.ts';
import { sharedGateSemaphore, type Semaphore } from './semaphore.ts';

/** What the studio's look_at_pages asks for: structurally its `LookRequest`, so this module imports nothing of the studio. */
export interface LookInput {
  readonly storeId: string;
  readonly files: ThemeSource;
  readonly binaryContents: ThemeBinaries | undefined;
  readonly signal: AbortSignal;
}

export type LookResult =
  | { readonly kind: 'shots'; readonly shots: readonly { readonly label: string; readonly bytes: Uint8Array }[] }
  | { readonly kind: 'render_error'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

export interface PageLooker {
  look(input: LookInput): Promise<LookResult>;
}

export interface PageLookerOptions {
  readonly renderer: Renderer;
  /** Where the sample media files are. Default: themes/sample-media of this repository. */
  readonly mediaDir?: string;
  readonly semaphore?: Semaphore;
  /** The data the pages are drawn on. Default: the store's own, with the AI's suggestions (what the merchant's preview shows). */
  readonly data?: (storeId: string) => DataSourceRef;
  /** Opens that data to find the first product. Default: the themes module's own reader. */
  readonly open?: (ref: DataSourceRef, locale: Locale) => Promise<OpenedStorefront>;
  /**
   * The store's media library, so its product pictures, logo and library images draw (a page prints them with the media host's
   * address). The bytes come from `read`, scoped to the store; the browser still reaches nothing else.
   */
  readonly media?: { readonly origin: string; readonly read: ServeMedia['read'] };
  /** Upper bound on a page going quiet after it loaded. */
  readonly settleMs?: number;
}

/** A screen: its CSS size and how much it is reduced in the picture. */
interface Screen {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

/** The desktop picture is 1008 px wide, the phone's is its own 390: both read well, and each is some tens of KB. */
export const SCREENS: readonly Screen[] = [
  { name: 'desktop', width: 1440, height: 900, scale: 0.7 },
  { name: 'phone', width: 390, height: 844, scale: 1 },
];

/** Pictures show the first two screens of a page, never the whole of a long one. */
const SCREENS_TALL = 2;
const JPEG_QUALITY = 70;
const LOAD_MS = 15_000;
const DEFAULT_SETTLE_MS = 5_000;
const DEFAULT_MEDIA = fileURLToPath(new URL('../../../../../themes/sample-media/', import.meta.url));
/** `content_for_header` is the engine's, never the theme's: the gate stands in for it, and so does a look. */
const HEAD = '<title>Look</title><meta name="description" content="look">';

interface Target {
  readonly name: string;
  readonly template: 'index' | 'product';
  readonly path: string;
  readonly handle: string | undefined;
}

function failureText(target: string, failure: RenderFailure): string {
  switch (failure.kind) {
    case 'liquid':
      return `${target}: ${failure.message}${failure.file === undefined ? '' : ` (in ${failure.file})`}`;
    case 'missing_template':
      return `${target}: there is no templates/${failure.template}.json`;
    case 'timeout':
      return `${target}: drawing the page took too long.`;
    case 'budget':
      return `${target}: the page asks for too much data (${String(failure.queries)} loads).`;
    case 'output_too_large':
      return `${target}: the page is too large (${String(failure.bytes)} bytes).`;
    case 'data':
      return `${target}: the store's data could not be read.`;
    default:
      return `${target}: the page could not be drawn.`;
  }
}

async function firstProductHandle(open: NonNullable<PageLookerOptions['open']>, ref: DataSourceRef): Promise<{ handle: string | undefined; locale: Locale }> {
  const opened = await open(ref, 'ar');
  try {
    const [shop, products] = await Promise.all([opened.data.shop(), opened.data.allProducts({ page: 1, pageSize: 1 })]);
    return { handle: products.items[0]?.handle, locale: LOCALES.find((one) => one === shop.primaryLocale) ?? 'ar' };
  } finally {
    await opened.close().catch(() => undefined);
  }
}

async function loadedImages(page: import('playwright').Page, settleMs: number): Promise<void> {
  // Lazy pictures wait for the page to be scrolled to them: walk the part that will be photographed, then come back.
  await page.evaluate(async (steps) => {
    for (let i = 1; i <= steps; i += 1) {
      window.scrollTo(0, (window.innerHeight * i) / 2);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    window.scrollTo(0, 0);
  }, SCREENS_TALL * 2).catch(() => undefined);
  await page
    .evaluate(() => Promise.all([...document.images].map((image) => (image.complete ? Promise.resolve() : image.decode().catch(() => undefined)))).then(() => undefined))
    .catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: settleMs }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready.then(() => undefined)).catch(() => undefined);
}

async function photograph(browser: Browser, run: BrowserRun, shared: { mediaDir: string; settleMs: number; media?: ServeMedia }, page: { html: string; path: string; locale: Locale }, screen: Screen): Promise<Uint8Array> {
  const context = await browser.newContext({ viewport: { width: screen.width, height: screen.height }, deviceScaleFactor: screen.scale, serviceWorkers: 'block', locale: page.locale });
  try {
    const { media } = shared;
    // The page may print the media host's address for a picture; the policy lets the browser ask for exactly that origin, and the route answers it.
    const csp = media === undefined ? undefined : GATE_CSP.replace("img-src 'self' https://media.gate.invalid", `img-src 'self' ${media.origin}`);
    await serveGate(context, { run, mediaDir: shared.mediaDir, path: page.path, html: page.html, ...(media === undefined ? {} : { media }), ...(csp === undefined ? {} : { csp }) });
    const tab = await context.newPage();
    tab.setDefaultTimeout(LOAD_MS);
    await tab.goto(`${GATE_ORIGIN}${page.path}`, { waitUntil: 'load', timeout: LOAD_MS });
    await loadedImages(tab, shared.settleMs);
    const total = await tab.evaluate(() => document.documentElement.scrollHeight);
    const height = Math.max(1, Math.min(total, screen.height * SCREENS_TALL));
    return await tab.screenshot({ type: 'jpeg', quality: JPEG_QUALITY, fullPage: true, clip: { x: 0, y: 0, width: screen.width, height } });
  } finally {
    await context.close().catch(() => undefined);
  }
}

export function createPageLooker(options: PageLookerOptions): PageLooker {
  const semaphore = options.semaphore ?? sharedGateSemaphore();
  const mediaDir = options.mediaDir ?? DEFAULT_MEDIA;
  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
  const dataOf = options.data ?? ((storeId: string): DataSourceRef => ({ kind: 'store', storeId, suggestions: true, ...(options.media === undefined ? {} : { mediaOrigin: options.media.origin }) }));
  const open = options.open ?? openStorefrontData;

  async function render(input: LookInput): Promise<{ readonly pages: readonly (Target & { html: string; locale: Locale })[] } | { readonly error: string } | { readonly down: string }> {
    const ref = dataOf(input.storeId);
    let first: Awaited<ReturnType<typeof firstProductHandle>>;
    try {
      first = await firstProductHandle(open, ref);
    } catch (error) {
      return { down: `the store's data could not be opened: ${error instanceof Error ? error.message.split('\n')[0] ?? '' : 'error'}` };
    }
    const targets: Target[] = [
      { name: 'home page', template: 'index', path: '/', handle: undefined },
      ...(first.handle === undefined ? [] : [{ name: 'product page', template: 'product' as const, path: `/products/${first.handle}`, handle: first.handle }]),
    ];
    const versionId = versionIdOf(input.files);
    const pages: (Target & { html: string; locale: Locale })[] = [];
    for (const target of targets) {
      const asked = { ...request(versionId, input.files, 'sample', undefined, first.locale, { template: target.template, path: target.path, handle: target.handle, query: {} }), data: ref, head: HEAD };
      const result = await options.renderer.render(asked);
      if (!result.ok) return result.failure.kind === 'data' ? { down: failureText(target.name, result.failure) } : { error: failureText(target.name, result.failure) };
      pages.push({ ...target, html: result.html, locale: first.locale });
    }
    return { pages };
  }

  return {
    async look(input) {
      const drawn = await render(input);
      if ('error' in drawn) return { kind: 'render_error', message: drawn.error };
      if ('down' in drawn) return { kind: 'unavailable', reason: drawn.down };

      const binaries = input.binaryContents;
      const run: BrowserRun = {
        assetPrefix: `/assets/${versionIdOf(input.files)}/`,
        pages: [],
        files: input.files,
        readBinary: (path) => Promise.resolve(binaries !== undefined && Object.hasOwn(binaries, path) ? binaries[path] : undefined),
        signal: input.signal,
      };
      const give = await semaphore.acquire();
      let browser: Browser | undefined;
      try {
        try {
          browser = await chromium.launch();
        } catch (error) {
          return { kind: 'unavailable', reason: `Chromium did not start: ${error instanceof Error ? (error.message.split('\n')[0] ?? 'error') : 'error'}` };
        }
        const stop = (): void => void browser?.close().catch(() => undefined);
        input.signal.addEventListener('abort', stop, { once: true });
        try {
          const shots: { label: string; bytes: Uint8Array }[] = [];
          for (const page of drawn.pages) {
            for (const screen of SCREENS) {
              const label = `${page.name}, ${screen.name} (${String(screen.width)} px wide)`;
              try {
                const media = options.media === undefined ? undefined : { ...options.media, storeId: input.storeId };
                shots.push({ label, bytes: await photograph(browser, run, { mediaDir, settleMs, ...(media === undefined ? {} : { media }) }, page, screen) });
              } catch (error) {
                if (input.signal.aborted) return { kind: 'unavailable', reason: 'the look took too long' };
                return { kind: 'render_error', message: `${label}: the page did not finish loading in the browser (${error instanceof Error ? (error.message.split('\n')[0] ?? 'error') : 'error'}).` };
              }
            }
          }
          return { kind: 'shots', shots };
        } finally {
          input.signal.removeEventListener('abort', stop);
        }
      } finally {
        await browser?.close().catch(() => undefined);
        give();
      }
    },
  };
}
