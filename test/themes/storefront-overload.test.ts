// What a visitor gets when the database is too busy (spec 11.6, 15): never a
// 500 for something that passes in a moment. A statement Postgres cancelled, a
// connection it refused or dropped, a render or a queue that ran out of time:
// the engine's 503 page with Retry-After. A real bug is still a 500.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStorefront } from '../../src/modules/themes/application/storefront/index.ts';
import type { Database } from '../../src/kernel/db/index.ts';
import type { RenderResult } from '../../src/modules/themes/domain/render-types.ts';
import { createPostgresStorefrontPorts } from '../../src/modules/themes/infra/storefront/index.ts';
import { pgError, socketError } from './render-transient-data.ts';
import { startHarness, storeHost, URLS, type Harness } from './storefront-kit.ts';

let h: Harness;
let forced: RenderResult | undefined;

beforeAll(async () => {
  h = await startHarness({
    // Longer than Postgres's own 2 s statement limit, so the database's cancel arrives before the kill timer.
    renderTimeoutMs: 4000,
    wrapRenderer: (real) => ({
      render: async (request): Promise<RenderResult> => (forced === undefined ? real.render(request) : forced),
      close: () => real.close(),
    }),
  });
  await h.seedLiveStore('busy-shop');
});
afterAll(async () => {
  await h.close();
});

const isEnginePage = (body: string, kind: string): boolean => body.includes(`data-engine-page="${kind}"`);

describe('a render that failed because the database was busy', () => {
  it('is a 503 with Retry-After and a reason in the log, not a 500', async () => {
    forced = { ok: false, failure: { kind: 'data', message: 'canceling statement due to statement timeout', transient: true }, ms: 2001 };
    try {
      const res = await h.get(storeHost('busy-shop'), '/');
      expect(res.statusCode).toBe(503);
      expect(res.headers['retry-after']).toBeDefined();
      expect(res.headers['cache-control']).toBe('no-store');
      expect(isEnginePage(res.body, 'unavailable')).toBe(true);
      expect(res.body).not.toContain('statement timeout');
      expect(h.calls.logged.at(-1)?.fields).toMatchObject({ reason: 'data_unavailable' });
    } finally {
      forced = undefined;
    }
  });

  it('is a 500 when the data failure is not transient', async () => {
    forced = { ok: false, failure: { kind: 'data', message: 'bug' }, ms: 1 };
    try {
      const res = await h.get(storeHost('busy-shop'), '/');
      expect(res.statusCode).toBe(500);
      expect(h.calls.logged.at(-1)?.fields).toMatchObject({ reason: 'render_error' });
    } finally {
      forced = undefined;
    }
  });
});

describe('Postgres cancelling a statement before the render timer fires', () => {
  it('answers 503 through the real pool, worker and database', async () => {
    // Every table the home page reads, locked: its queries wait until Postgres cancels them at 2 s.
    const locker = await h.td.admin.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('LOCK TABLE catalog_products, catalog_variants, catalog_collections, catalog_collection_products, catalog_product_images IN ACCESS EXCLUSIVE MODE');
      const started = performance.now();
      const res = await h.get(storeHost('busy-shop'), '/');
      const took = performance.now() - started;
      expect(took).toBeGreaterThan(1900);
      expect(took).toBeLessThan(3900);
      expect(res.statusCode).toBe(503);
      expect(res.headers['retry-after']).toBeDefined();
      // The page revision now counts the scheduled products (spec 18.5), so the first read that is cancelled may be that one,
      // on the main thread (an unavailable error), or the render's own queries in the worker (a transient data failure).
      const fields = h.calls.logged.at(-1)?.fields;
      if (fields?.['failure'] === undefined) expect(fields).toMatchObject({ error: 'AppError' });
      else expect(fields).toMatchObject({ failure: { kind: 'data', transient: true } });
    } finally {
      await locker.query('ROLLBACK');
      locker.release();
    }
  }, 20_000);
});

/** A Database that fails or counts, over the real one. */
function wrapped(real: Database, onWithStore: () => Promise<never> | undefined): { db: Database; calls: () => number } {
  let calls = 0;
  const db: Database = {
    withStore: (storeId, fn) => {
      calls += 1;
      return onWithStore() ?? real.withStore(storeId, fn);
    },
    withPlatform: (fn) => real.withPlatform(fn),
    resolveStore: (host) => real.resolveStore(host),
    close: () => real.close(),
  };
  return { db, calls: () => calls };
}

function storefrontOn(db: Database): ReturnType<typeof createStorefront> {
  const ports = createPostgresStorefrontPorts(db);
  const never: RenderResult = { ok: true, html: '<html></html>', queries: 0, ms: 1 };
  return createStorefront({
    urls: URLS,
    ...ports,
    previews: { resolve: () => Promise.resolve(undefined) },
    renderer: { render: () => Promise.resolve(never), close: () => Promise.resolve() },
    log: { error: () => undefined },
  });
}

describe('the database failing under the storefront itself, before any render', () => {
  const page = { host: storeHost('busy-shop'), path: '/', search: '', serviceWorkerFetch: false };

  it.each([
    ['a cancelled statement', () => pgError('57014', 'canceling statement due to statement timeout')],
    ['too many clients', () => pgError('53300', 'sorry, too many clients already')],
    ['a dropped connection', () => new Error('Connection terminated unexpectedly')],
    ['a refused connection', () => socketError('ECONNREFUSED')],
  ])('%s is a 503 with Retry-After', async (_name, make) => {
    const { db } = wrapped(h.td.db, () => Promise.reject(make()));
    const response = await storefrontOn(db).serve(page);
    expect(response.status).toBe(503);
    expect(response.retryAfterSeconds).toBeGreaterThan(0);
    expect(response.engine).toBe('unavailable');
  });

  it('a bug in a query is still a 500', async () => {
    const { db } = wrapped(h.td.db, () => Promise.reject(pgError('42P01', 'relation "nope" does not exist')));
    const response = await storefrontOn(db).serve(page);
    expect(response.status).toBe(500);
    expect(response.engine).toBe('error');
  });
});

describe('a page costs the database one transaction of the storefront, not two', () => {
  it('the published version and the head are read together, so a warm page opens one withStore', async () => {
    const { db, calls } = wrapped(h.td.db, () => undefined);
    const storefront = storefrontOn(db);
    const page = { host: storeHost('busy-shop'), path: '/', search: '', serviceWorkerFetch: false };
    // The first request also reads the theme's files into the cache.
    expect((await storefront.serve(page)).status).toBe(200);
    const before = calls();
    expect((await storefront.serve(page)).status).toBe(200);
    expect(calls() - before).toBe(1);
  });
});

function slowStorefront(
  db: Database,
  headDelayMs: number,
  waitBudgetMs: number,
): { storefront: ReturnType<typeof createStorefront>; renders: () => number; logged: string[] } {
  const ports = createPostgresStorefrontPorts(db);
  let renders = 0;
  const logged: string[] = [];
  const storefront = createStorefront({
    urls: URLS,
    ...ports,
    head: {
      load: async (storeId, subject, options) => {
        await new Promise((resolve) => setTimeout(resolve, headDelayMs));
        return ports.head.load(storeId, subject, options);
      },
    },
    previews: { resolve: () => Promise.resolve(undefined) },
    renderer: {
      render: () => {
        renders += 1;
        return Promise.resolve<RenderResult>({ ok: true, html: '<html></html>', queries: 0, ms: 1 });
      },
      close: () => Promise.resolve(),
    },
    log: { error: (event) => void logged.push(event) },
    waitBudgetMs,
  });
  return { storefront, renders: () => renders, logged };
}

describe('a request that waited too long is shed, not rendered late', () => {
  const page = { host: storeHost('busy-shop'), path: '/', search: '', serviceWorkerFetch: false };

  it('answers 503 with Retry-After once the budget is spent, and never calls the renderer', async () => {
    const { storefront, renders, logged } = slowStorefront(h.td.db, 150, 60);
    const response = await storefront.serve(page);
    expect(response.status).toBe(503);
    expect(response.retryAfterSeconds).toBeGreaterThan(0);
    expect(response.engine).toBe('unavailable');
    expect(renders()).toBe(0);
    expect(logged).toContain('storefront.shed');
  });

  it('renders normally when the wait stays within the budget', async () => {
    const { storefront, renders } = slowStorefront(h.td.db, 10, 5000);
    expect((await storefront.serve(page)).status).toBe(200);
    expect(renders()).toBe(1);
  });
});

describe('a theme file asked for while the database is busy', () => {
  it('is a 503 with Retry-After, not a 500', async () => {
    const { db } = wrapped(h.td.db, () => Promise.reject(pgError('57014', 'canceling statement due to statement timeout')));
    const versionId = '00000000-0000-4000-8000-000000000001';
    const response = await storefrontOn(db).asset({ host: storeHost('busy-shop'), version: versionId, file: 'theme.css', serviceWorkerFetch: false });
    expect(response.kind).toBe('page');
    if (response.kind === 'page') {
      expect(response.status).toBe(503);
      expect(response.retryAfterSeconds).toBeGreaterThan(0);
    }
  });
});
