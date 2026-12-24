// Shared set-up for the storefront HTTP tests (spec 11.3, 11.4, 11.7): a cloned
// database, the real render pool on the render role, the real use case and its
// Postgres ports, and a Fastify instance with the storefront plugin. A test file
// builds one harness and seeds stores into it.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import { createFixedClock, type FixedClock } from '../../src/kernel/clock.ts';
import { createPlatformFonts, PLATFORM_FONTS_DIR } from '../../src/modules/themes/infra/fonts/platform-fonts.ts';
import { storefrontCartRoutes } from '../../src/modules/checkout/http/storefront-cart-routes.ts';
import { createPostgresCheckout } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createCheckoutService, type CheckoutService } from '../../src/modules/checkout/index.ts';
import { createCartReader } from '../../src/storefront-cart.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { createPreviewTokens, type PreviewTokens } from '../../src/modules/themes/application/preview-token.ts';
import { createPageCache, createStorefront, type LiveSnapshotReader, type PolicyPageSource, type StoreAdmission, type StorefrontLog } from '../../src/modules/themes/application/storefront/index.ts';
import type { RenderRequest, RenderResult, Renderer, ThemeSource } from '../../src/modules/themes/domain/render-types.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { createPostgresStorefrontPorts, createSampleMedia } from '../../src/modules/themes/infra/storefront/index.ts';
import { storefrontRoutes } from '../../src/modules/themes/http/storefront-routes.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { seedStore, seedVersion, type SeededStore } from './db-seed.ts';

export const URLS: UrlConfig = { scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };

const BASE_ROOT = fileURLToPath(new URL('../../themes/base/', import.meta.url));
const SAMPLE_MEDIA_ROOT = fileURLToPath(new URL('../../themes/sample-media/', import.meta.url));

let baseFiles: ThemeSource | undefined;

/** Every text file of themes/base, by theme path. */
export async function baseThemeFiles(): Promise<ThemeSource> {
  if (baseFiles !== undefined) return baseFiles;
  const files: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      // `presets/` at the root is the platform's data about the base theme, not a part of it.
      if (entry.isDirectory() && dir === BASE_ROOT && entry.name === 'presets') continue;
      if (entry.isDirectory()) await walk(path);
      else if (/\.(liquid|json|css|js)$/u.test(entry.name)) files[relative(BASE_ROOT, path).split(sep).join('/')] = await readFile(path, 'utf8');
    }
  }
  await walk(BASE_ROOT);
  baseFiles = files;
  return files;
}

/** The base theme with a marker on the body, so a test can tell which version was rendered. */
export async function markedThemeFiles(marker: string): Promise<ThemeSource> {
  const files = await baseThemeFiles();
  const layout = files['layout/theme.liquid'] ?? '';
  return { ...files, 'layout/theme.liquid': layout.replace('<body ', `<body data-version="${marker}" `) };
}

export interface HarnessOptions {
  /** Wraps the real renderer: to count calls or to make it fail. */
  readonly wrapRenderer?: (real: Renderer) => Renderer;
  readonly poolSize?: number;
  /** The render pool's kill timer; the default is the contract's 2 s. */
  readonly renderTimeoutMs?: number;
  readonly sampleMedia?: boolean;
  readonly cacheBytes?: number;
  /** The per-store cap on rendered pages (spec 16). Off by default. */
  readonly admission?: StoreAdmission;
  /** Keep rendered pages in the page cache (spec 11.6), with room for this many bytes. Off by default: most tests count renders. */
  readonly pageCacheBytes?: number;
  /** Told whether each cacheable page was in the page cache (the metrics' hit rate). */
  readonly onPageCache?: (result: 'hit' | 'miss') => void;
  /** Wire the real cart: the checkout service behind the storefront's cart reader, and the cart's own doors (/cart/add ...). */
  readonly cart?: boolean;
  /** The store policies the storefront draws at /policies/<kind> (the composition root wires the real ones). */
  readonly policies?: PolicyPageSource;
  /** What a running build shows on a preview address (spec 11.8). */
  readonly live?: LiveSnapshotReader;
  /** Serve through the hot path (spec 18.1): host and revision remembered for a few seconds, kept pages served without a query. Off by default: most tests change data and expect it at once. */
  readonly hotPath?: boolean;
  /** The clock the hot path ages its memory by; share one between two harnesses to move both. */
  readonly clock?: FixedClock;
  /** An existing test database to serve from (its owner drops it); the harness makes and drops its own otherwise. */
  readonly database?: TestDatabase;
}

export interface Calls {
  renders: number;
  readonly renderRequests: RenderRequest[];
  readonly logged: { readonly event: string; readonly fields: Readonly<Record<string, unknown>> }[];
}

export interface Harness {
  readonly td: TestDatabase;
  readonly app: FastifyInstance;
  readonly clock: FixedClock;
  readonly previews: PreviewTokens;
  readonly calls: Calls;
  readonly pool: RenderPool;
  /** The checkout service the cart is read through; set when the harness was started with `cart: true`. */
  readonly checkout: CheckoutService | undefined;
  /** One request to a host; the status, headers and body come back. */
  get(host: string, path: string, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  send(method: 'HEAD' | 'POST' | 'PUT' | 'DELETE' | 'OPTIONS', host: string, path: string): Promise<LightMyRequestResponse>;
  /** A store with its theme published (the base theme unless `files` is given). */
  seedLiveStore(subdomain: string, options?: { status?: string; files?: ThemeSource; nameAr?: string; nameEn?: string }): Promise<SeededStore & { readonly versionId: string }>;
  close(): Promise<void>;
}

export const storeHost = (subdomain: string): string => `${subdomain}.${URLS.storesDomain}`;
export const previewHost = (token: string, subdomain: string): string => `${token}--${subdomain}.${URLS.storesDomain}`;

export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const td = options.database ?? (await createTestDatabase());
  // The render workers connect from the environment: point them at the clone.
  const previousDatabase = process.env['PGDATABASE'];
  process.env['PGDATABASE'] = td.name;
  // Kept for the harness's whole life: a worker that is replaced after a kill reads it again.
  const pool = createRenderPool({ size: options.poolSize ?? 2, ...(options.renderTimeoutMs === undefined ? {} : { renderTimeoutMs: options.renderTimeoutMs }) });
  await pool.ready();

  const calls: Calls = { renders: 0, renderRequests: [], logged: [] };
  const counting: Renderer = {
    async render(request): Promise<RenderResult> {
      calls.renders += 1;
      calls.renderRequests.push(request);
      return pool.render(request);
    },
    close: () => pool.close(),
  };
  const renderer = options.wrapRenderer === undefined ? counting : options.wrapRenderer(counting);

  const clock = options.clock ?? createFixedClock(new Date());
  const previews = createPreviewTokens({ store: createPostgresPreviewTokenStore(td.db), clock });
  const { revisions, ...ports } = createPostgresStorefrontPorts(td.db, options.cacheBytes === undefined ? {} : { cacheBytes: options.cacheBytes });
  const log: StorefrontLog = { error: (event, fields) => void calls.logged.push({ event, fields }) };
  const checkout = options.cart === true ? createCheckoutService({ repository: createPostgresCheckout(td.db), stores: { resolve: (subdomain) => td.db.resolveStore(subdomain) }, clock }) : undefined;
  const storefront = createStorefront({
    urls: URLS,
    ...(checkout === undefined ? {} : { cart: createCartReader(checkout) }),
    ...(options.policies === undefined ? {} : { policies: options.policies }),
    ...ports,
    ...(options.hotPath === true ? { revisions, clock } : {}),
    previews,
    renderer,
    log,
    ...(options.live === undefined ? {} : { live: options.live }),
    ...(options.admission === undefined ? {} : { admission: options.admission }),
    ...(options.pageCacheBytes === undefined ? {} : { cache: createPageCache({ maxBytes: options.pageCacheBytes }) }),
    ...(options.onPageCache === undefined ? {} : { onPageCache: options.onPageCache }),
  });

  const app = Fastify({ logger: false });
  if (checkout !== undefined) await app.register(storefrontCartRoutes({ checkout, urls: URLS }));
  await app.register(
    storefrontRoutes({
      storefront,
      urls: URLS,
      // As in production: a theme that names a platform font reads it from /_fonts/.
      platformFonts: createPlatformFonts({ dir: PLATFORM_FONTS_DIR }),
      ...(options.sampleMedia === true ? { sampleMedia: createSampleMedia(SAMPLE_MEDIA_ROOT) } : {}),
    }),
  );
  await app.ready();

  return {
    td,
    app,
    clock,
    previews,
    calls,
    pool,
    checkout,
    get: (host, path, headers = {}) => app.inject({ method: 'GET', url: path, headers: { host, ...headers } }),
    send: (method, host, path) => app.inject({ method, url: path, headers: { host } }),
    async seedLiveStore(subdomain, seedOptions = {}) {
      const store = await seedStore(td, subdomain, { nameAr: seedOptions.nameAr ?? `متجر ${subdomain}`, nameEn: seedOptions.nameEn ?? `Shop ${subdomain}`, currency: 'QAR' });
      // A closed or suspended store carries the time it got there (migration 0008's checks).
      await td.admin.query(
        `UPDATE stores SET status = $2,
           closed_at = CASE WHEN $2 IN ('closed', 'deleted') THEN now() END,
           suspended_at = CASE WHEN $2 = 'suspended' THEN now() END,
           deleted_at = CASE WHEN $2 = 'deleted' THEN now() END
         WHERE id = $1`,
        [store.id, seedOptions.status ?? 'active'],
      );
      const versionId = await seedVersion(td, store.id, { final: 'published', files: seedOptions.files ?? (await baseThemeFiles()) });
      return { ...store, versionId };
    },
    async close() {
      await app.close();
      await pool.close();
      if (previousDatabase === undefined) delete process.env['PGDATABASE'];
      else process.env['PGDATABASE'] = previousDatabase;
      if (options.database === undefined) await td.drop();
    },
  };
}
