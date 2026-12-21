// The storefront over HTTP (spec 11.3, 11.6, 11.7): routes and their statuses,
// the headers every response carries, stores that are not open, render
// failures, and the assets of a theme version.
import { SHARED_PAGE_CACHE } from '../../src/kernel/http/shared-cache.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RenderFailure, RenderResult } from '../../src/modules/themes/domain/render-types.ts';
import { seedCollection, seedPage, seedProduct, seedStore, seedVersion, type SeededStore } from './db-seed.ts';
import { baseThemeFiles, startHarness, storeHost, type Harness } from './storefront-kit.ts';

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' http://media.stores.localhost; font-src 'self'; connect-src 'self'; " +
  "form-action 'self' http://checkout.stores.localhost; base-uri 'none'; frame-src 'none'; " +
  "worker-src 'none'; object-src 'none'; frame-ancestors http://arabfy.localhost";

let h: Harness;
let alpha: SeededStore & { versionId: string };
let forced: RenderFailure | undefined;
let oudVariant: string;

beforeAll(async () => {
  h = await startHarness({
    wrapRenderer: (real) => ({
      render: async (request): Promise<RenderResult> =>
        forced === undefined ? real.render(request) : { ok: false, failure: forced, ms: 1 },
      close: () => real.close(),
    }),
  });
  alpha = await h.seedLiveStore('alpha-shop');
  const oud = await seedProduct(h.td, alpha.id, {
    handle: 'oud',
    titleAr: 'عود أصلي',
    titleEn: 'Genuine Oud',
    descriptionAr: 'وصف العود',
    descriptionEn: 'About oud',
    variants: [{ price: 12_500 }],
    images: [{ src: '/sample-media/oud.png' }],
  });
  oudVariant = oud.variantIds[0] ?? '';
  await seedProduct(h.td, alpha.id, { handle: 'hidden-draft', status: 'draft' });
  await seedCollection(h.td, alpha.id, { handle: 'perfumes', titleAr: 'عطور', titleEn: 'Perfumes', productIds: [oud.id] });
  await seedCollection(h.td, alpha.id, { handle: 'hidden-collection', status: 'draft' });
  await seedPage(h.td, alpha.id, { handle: 'about' });
  await seedPage(h.td, alpha.id, { handle: 'hidden-page', status: 'draft' });

  await h.seedLiveStore('pending-shop', { status: 'pending_review' });
  await h.seedLiveStore('suspended-shop', { status: 'suspended' });
  await h.seedLiveStore('closed-shop', { status: 'closed' });
  const gone = await h.seedLiveStore('deleted-shop');
  await h.td.admin.query("UPDATE stores SET status = 'deleted', deleted_at = now() WHERE id = $1", [gone.id]);
  await h.seedLiveStore('no-theme-shop').then((s) => h.td.admin.query('UPDATE theme_versions SET status = $2 WHERE id = $1', [s.versionId, 'superseded']));
});

afterAll(async () => {
  await h.close();
});

const asset = (version: string, file: string, headers: Record<string, string> = {}): ReturnType<Harness['get']> =>
  h.get(storeHost('alpha-shop'), `/assets/${version}/${file}`, headers);
const isEnginePage = (body: string): boolean => body.includes('data-engine-page=');
const isThemePage = (body: string): boolean => body.includes('<main id="main"');

describe('routes and statuses', () => {
  it.each([
    ['/', 'index'],
    ['/products/oud', 'product'],
    ['/collections/perfumes', 'collection'],
    ['/collections/all', 'collection'],
    ['/collections', 'list-collections'],
    ['/pages/about', 'page'],
    ['/search', 'search'],
    ['/search?q=oud&page=1', 'search'],
    ['/cart', 'cart'],
  ])('%s renders the %s template with status 200', async (path, template) => {
    const res = await h.get(storeHost('alpha-shop'), path);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(isThemePage(res.body)).toBe(true);
    const request = h.calls.renderRequests.at(-1);
    expect(request?.template).toBe(template);
    expect(request?.themeVersionId).toBe(alpha.versionId);
    expect(request?.data).toEqual({ kind: 'store', storeId: alpha.id, mediaOrigin: 'http://media.stores.localhost' });
  });

  it('shows the product, in the store language, under the engine head', async () => {
    const res = await h.get(storeHost('alpha-shop'), '/products/oud');
    expect(res.body).toContain('عود أصلي');
    expect(res.body).toContain('<html lang="ar" dir="rtl">');
    expect(res.body).toContain('<title>عود أصلي | متجر alpha-shop</title>');
    expect(res.body).toContain('<link rel="canonical" href="http://alpha-shop.stores.localhost/products/oud">');
    expect(res.body).toContain('<meta property="og:image" content="http://alpha-shop.stores.localhost/sample-media/oud.png">');
  });

  it.each([
    '/nope',
    '/products/missing',
    '/products/hidden-draft',
    '/collections/missing',
    '/collections/hidden-collection',
    '/pages/missing',
    '/pages/hidden-page',
    '/products/oud/extra',
    '/cart/anything',
  ])('%s is the theme 404 template with status 404', async (path) => {
    const res = await h.get(storeHost('alpha-shop'), path);
    expect(res.statusCode).toBe(404);
    expect(isThemePage(res.body)).toBe(true);
    expect(res.body).toContain('الصفحة غير موجودة');
    expect(res.body).toContain('<meta name="robots" content="noindex">');
    expect(h.calls.renderRequests.at(-1)?.template).toBe('404');
  });

  it('passes only q and page on to the theme, cleaned', async () => {
    await h.get(storeHost('alpha-shop'), '/search?utm=x&q=%20oud%20&page=3&a=1');
    expect(h.calls.renderRequests.at(-1)?.query).toEqual({ page: '3', q: 'oud' });
  });
});

describe('headers', () => {
  it.each(['/', '/products/oud', '/nope', '/assets/{v}/theme.css'])('%s carries the full policy and nosniff', async (path) => {
    const res = await h.get(storeHost('alpha-shop'), path.replace('{v}', alpha.versionId));
    expect(res.headers['content-security-policy']).toBe(CSP);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('the policy of an engine page and of a refused method is the same one', async () => {
    expect((await h.get(storeHost('suspended-shop'), '/')).headers['content-security-policy']).toBe(CSP);
    expect((await h.get('nobody.stores.localhost', '/')).headers['content-security-policy']).toBe(CSP);
    expect((await h.send('POST', storeHost('alpha-shop'), '/')).headers['content-security-policy']).toBe(CSP);
  });

  it.each(['/', '/products/oud', '/collections/perfumes', '/nope', '/products/missing', '/assets/{v}/theme.css'])(
    '%s sets no cookie',
    async (path) => {
      const res = await h.get(storeHost('alpha-shop'), path.replace('{v}', alpha.versionId));
      expect(res.headers['set-cookie']).toBeUndefined();
    },
  );

  it('browse pages are kept by a shared cache for a minute, ask the browser to revalidate, and carry an ETag', async () => {
    const res = await h.get(storeHost('alpha-shop'), '/products/oud');
    expect(res.headers['cache-control']).toBe(SHARED_PAGE_CACHE);
    expect(res.headers['etag']).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-robots-tag']).toBeUndefined();
  });

  it('answers 304 to a matching If-None-Match, with no body', async () => {
    const first = await h.get(storeHost('alpha-shop'), '/products/oud');
    const etag = String(first.headers['etag']);
    const again = await h.get(storeHost('alpha-shop'), '/products/oud', { 'if-none-match': etag });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
    expect(again.headers['etag']).toBe(etag);
    expect(again.headers['cache-control']).toBe(SHARED_PAGE_CACHE);
    const other = await h.get(storeHost('alpha-shop'), '/products/oud', { 'if-none-match': 'W/"nothing"' });
    expect(other.statusCode).toBe(200);
  });

  it('changes the ETag when the data changes under the same theme version (never a stale 304)', async () => {
    const before = await h.get(storeHost('alpha-shop'), '/products/oud');
    await h.td.admin.query('UPDATE catalog_variants SET price_amount = 99900 WHERE id = $1', [oudVariant]);
    const after = await h.get(storeHost('alpha-shop'), '/products/oud', { 'if-none-match': String(before.headers['etag']) });
    expect(after.statusCode).toBe(200);
    expect(after.headers['etag']).not.toBe(before.headers['etag']);
    expect(after.body).toContain('999.00');
  });

  it('answers HEAD like GET without the body', async () => {
    const get = await h.get(storeHost('alpha-shop'), '/');
    const head = await h.send('HEAD', storeHost('alpha-shop'), '/');
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
    expect(head.headers['content-security-policy']).toBe(CSP);
    expect(head.headers['cache-control']).toBe(get.headers['cache-control']);
  });
});

describe('request limits', () => {
  it.each(['POST', 'PUT', 'DELETE', 'OPTIONS'] as const)('%s is refused with 405 and the allowed methods', async (method) => {
    const res = await h.send(method, storeHost('alpha-shop'), '/');
    expect(res.statusCode).toBe(405);
    expect(res.headers['allow']).toBe('GET, HEAD');
  });

  it('refuses a body on a method it does not take, and reads none of it', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/cart/add',
      headers: { host: storeHost('alpha-shop'), 'content-type': 'application/json' },
      payload: JSON.stringify({ filler: 'x'.repeat(100_000) }),
    });
    expect(res.statusCode).toBe(405);
  });

  it('refuses an address longer than 2000 characters', async () => {
    const res = await h.get(storeHost('alpha-shop'), `/search?q=${'a'.repeat(2100)}`);
    expect(res.statusCode).toBe(414);
  });

  it('answers an address that is not valid percent-encoding with 400 from the framework, and reads no theme', async () => {
    const renders = h.calls.renders;
    const res = await h.get(storeHost('alpha-shop'), '/products/%E0%A4%A');
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain('<main id="main"');
    expect(h.calls.renders).toBe(renders);
  });
});

describe('hosts and stores that are not open', () => {
  it.each([
    ['an unknown store', 'nobody.stores.localhost'],
    ['the platform domain', 'arabfy.localhost'],
    ['the admin host', 'admin.arabfy.localhost'],
    ['the checkout host', 'checkout.stores.localhost'],
    ['a foreign domain', 'alpha-shop.evil.example'],
    ['a malformed host', 'alpha shop!.stores.localhost'],
    ['a reserved name', 'www.stores.localhost'],
  ])('%s is a 404 from the engine, and the theme is never touched', async (_name, host) => {
    const before = h.calls.renders;
    const res = await h.get(host, '/');
    expect(res.statusCode).toBe(404);
    expect(isEnginePage(res.body)).toBe(true);
    expect(isThemePage(res.body)).toBe(false);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(h.calls.renders).toBe(before);
  });

  it('a request with no Host header is a 404 too', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/', headers: { host: '' } });
    expect(res.statusCode).toBe(404);
  });

  // Item 4 of the audit: a shopper told «not available», not a bare 404; the status says what it is (spec 11.6, SEC-11).
  it.each([
    ['suspended-shop', 503],
    ['pending-shop', 503],
    ['closed-shop', 410],
  ])('%s gets the «store not available» page with %i, never its theme', async (subdomain, status) => {
    const before = h.calls.renders;
    for (const path of ['/', '/products/oud', `/assets/${alpha.versionId}/theme.css`]) {
      const res = await h.get(storeHost(subdomain), path);
      expect(res.statusCode).toBe(status);
      expect(isThemePage(res.body)).toBe(false);
      expect(res.body).toContain('هذا المتجر غير متاح حاليًا');
      expect(res.body).toContain('This store is not available right now');
      expect(res.body).toContain('<meta name="robots" content="noindex">');
      expect(res.headers['x-robots-tag']).toBe('noindex');
      expect(res.headers['cache-control']).toBe('no-store');
      // The reason is the platform's business: the page names neither the state nor the store.
      expect(res.body).not.toMatch(/suspend|pending|closed|موقوف|مراجعة|مغلق/iu);
      expect(res.body).not.toContain(subdomain);
    }
    expect(h.calls.renders).toBe(before);
  });

  it('a deleted store is a plain 404, as if it never was', async () => {
    const res = await h.get(storeHost('deleted-shop'), '/');
    expect(res.statusCode).toBe(404);
    expect(isEnginePage(res.body)).toBe(true);
    expect(res.body).not.toContain('هذا المتجر غير متاح حاليًا');
  });

  it('an active store does not carry noindex', async () => {
    const res = await h.get(storeHost('alpha-shop'), '/');
    expect(res.body).not.toContain('noindex');
  });

  it('a store with no published theme gets the engine 404 page', async () => {
    const res = await h.get(storeHost('no-theme-shop'), '/');
    expect(res.statusCode).toBe(404);
    expect(isEnginePage(res.body)).toBe(true);
  });
});

describe('when the render fails', () => {
  const FAILURES: readonly { readonly failure: RenderFailure; readonly status: number }[] = [
    { failure: { kind: 'liquid', message: 'secret theme detail', file: 'sections/x.liquid' }, status: 500 },
    { failure: { kind: 'budget', queries: 41 }, status: 500 },
    { failure: { kind: 'data', message: 'secret database detail' }, status: 500 },
    { failure: { kind: 'output_too_large', bytes: 9_999_999 }, status: 500 },
    { failure: { kind: 'missing_template', template: 'product' }, status: 500 },
    { failure: { kind: 'timeout' }, status: 503 },
  ];

  it.each(FAILURES)('$failure.kind gives an engine page with status $status, and a log line', async ({ failure, status }) => {
    forced = failure;
    try {
      const before = h.calls.logged.length;
      const res = await h.get(storeHost('alpha-shop'), '/products/oud');
      expect(res.statusCode).toBe(status);
      expect(isEnginePage(res.body)).toBe(true);
      expect(res.body).not.toContain('secret');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['etag']).toBeUndefined();
      expect(res.headers['content-security-policy']).toBe(CSP);
      if (status === 503) expect(res.headers['retry-after']).toBeDefined();
      expect(h.calls.logged).toHaveLength(before + 1);
      const entry = h.calls.logged.at(-1);
      expect(entry?.event).toBe('storefront.render_failed');
      // A database failure is logged as what it is, never with its words: they repeat the values of the statement (SEC-1).
      const kept = failure.kind === 'data' ? { kind: 'data', transient: false } : failure;
      expect(entry?.fields).toMatchObject({ storeId: alpha.id, versionId: alpha.versionId, template: 'product', failure: kept });
      if (failure.kind === 'data') expect(JSON.stringify(entry?.fields)).not.toContain('secret database detail');
    } finally {
      forced = undefined;
    }
  });

  it('a theme that does not parse is a real 500, and the next store is unaffected', async () => {
    const files = { ...(await baseThemeFiles()), 'layout/theme.liquid': '{% nosuchtag %}{{ content_for_header }}{{ content_for_layout }}' };
    await h.seedLiveStore('broken-shop', { files });
    const res = await h.get(storeHost('broken-shop'), '/');
    expect(res.statusCode).toBe(500);
    expect(isEnginePage(res.body)).toBe(true);
    expect((await h.get(storeHost('alpha-shop'), '/')).statusCode).toBe(200);
  });
});

describe('assets', () => {

  it('serves a stylesheet and a script with their types, for ever', async () => {
    const css = await asset(alpha.versionId, 'theme.css');
    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toBe('text/css; charset=utf-8');
    expect(css.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(css.body).toContain('--color-background');
    const js = await asset(alpha.versionId, 'theme.js');
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toBe('text/javascript; charset=utf-8');
  });

  it('never says a service worker may be installed', async () => {
    const res = await asset(alpha.versionId, 'theme.js');
    expect(res.headers['service-worker-allowed']).toBeUndefined();
  });

  it('refuses a request that is a service worker script fetch', async () => {
    const res = await asset(alpha.versionId, 'theme.js', { 'service-worker': 'script' });
    expect(res.statusCode).toBe(404);
    const page = await h.get(storeHost('alpha-shop'), '/', { 'service-worker': 'script' });
    expect(page.statusCode).toBe(404);
  });

  it('answers HEAD without the body', async () => {
    const res = await h.send('HEAD', storeHost('alpha-shop'), `/assets/${alpha.versionId}/theme.css`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('');
    expect(res.headers['content-type']).toBe('text/css; charset=utf-8');
  });

  it.each([
    ['a file the theme does not have', 'missing.css'],
    ['a file outside assets', '../layout/theme.liquid'],
    ['an encoded climb', '%2e%2e/layout/theme.liquid'],
    ['a nested climb', 'x/../../layout/theme.liquid'],
    ['a template', 'theme.liquid'],
    ['a backslash path', '..%5Clayout%5Ctheme.liquid'],
  ])('does not serve %s', async (_name, file) => {
    const res = await asset(alpha.versionId, file);
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('content_for_layout');
  });

  it('does not serve a version that is no uuid, or does not exist', async () => {
    expect((await asset('not-a-version', 'theme.css')).statusCode).toBe(404);
    expect((await asset('018f0000-0000-7000-8000-000000000000', 'theme.css')).statusCode).toBe(404);
  });

  it("does not serve another store's version", async () => {
    const other = await h.seedLiveStore('other-shop');
    expect((await asset(other.versionId, 'theme.css')).statusCode).toBe(404);
    expect((await h.get(storeHost('other-shop'), `/assets/${other.versionId}/theme.css`)).statusCode).toBe(200);
  });

  it('does not serve a draft or failed version, but does serve the one just replaced', async () => {
    const draft = await seedVersion(h.td, alpha.id, { final: 'draft', files: { 'assets/theme.css': 'body{}' } });
    expect((await asset(draft, 'theme.css')).statusCode).toBe(404);
    const failed = await seedVersion(h.td, alpha.id, { final: 'failed', files: { 'assets/theme.css': 'body{}' } });
    expect((await asset(failed, 'theme.css')).statusCode).toBe(404);
    const passed = await seedVersion(h.td, alpha.id, { final: 'passed', files: { 'assets/theme.css': 'body{}' } });
    expect((await asset(passed, 'theme.css')).statusCode).toBe(404);

    // A store whose theme was replaced: the old version still serves its files.
    const swapped = await seedStore(h.td, 'swap-shop');
    await h.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [swapped.id]);
    const old = await seedVersion(h.td, swapped.id, { final: 'superseded', files: { 'assets/theme.css': 'old{}' } });
    await seedVersion(h.td, swapped.id, { final: 'published', files: { 'assets/theme.css': 'new{}' } });
    const res = await h.get(storeHost('swap-shop'), `/assets/${old}/theme.css`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('old{}');
  });
});

describe('sample media', () => {
  it('is not served unless the wiring asks for it', async () => {
    const res = await h.get(storeHost('alpha-shop'), '/sample-media/oud.png');
    expect(res.statusCode).toBe(404);
    expect(isThemePage(res.body)).toBe(true);
  });

  it('is served in dev and test', async () => {
    const dev = await startHarness({ sampleMedia: true });
    try {
      await dev.seedLiveStore('media-shop');
      const res = await dev.get(storeHost('media-shop'), '/sample-media/oud.png');
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.rawPayload.subarray(1, 4).toString('latin1')).toBe('PNG');
      expect((await dev.get(storeHost('media-shop'), '/sample-media/../base/layout/theme.liquid')).statusCode).toBe(404);
      expect((await dev.get(storeHost('media-shop'), '/sample-media/%2e%2e%2fbase%2flayout%2ftheme.liquid')).statusCode).toBe(404);
      expect((await dev.get(storeHost('media-shop'), '/sample-media/none.png')).statusCode).toBe(404);
      expect((await dev.get(storeHost('media-shop'), '/sample-media/oud.svg')).statusCode).toBe(404);
    } finally {
      await dev.close();
    }
  });
});
