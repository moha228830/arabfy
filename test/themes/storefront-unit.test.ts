// The storefront's pure parts (spec 11.3, 11.7): which route a path is, the
// head the engine writes, the security policy string, and the bounded cache of
// theme files. No database, no renderer.
import { describe, expect, it } from 'vitest';
import { storefrontCsp } from '../../src/modules/themes/application/storefront/csp.ts';
import { buildContentForHeader } from '../../src/modules/themes/application/storefront/head.ts';
import { matchRoute } from '../../src/modules/themes/application/storefront/routes.ts';
import { createThemeFileCache } from '../../src/modules/themes/infra/storefront/theme-file-cache.ts';

describe('matchRoute', () => {
  it.each([
    ['/', 'index', undefined],
    ['/cart', 'cart', undefined],
    ['/search', 'search', undefined],
    ['/collections', 'list-collections', undefined],
    ['/collections/perfumes', 'collection', 'perfumes'],
    ['/collections/all', 'collection', 'all'],
    ['/products/amber-gold', 'product', 'amber-gold'],
    ['/pages/about', 'page', 'about'],
  ])('%s is the %s template', (path, template, handle) => {
    const route = matchRoute(path, '');
    expect(route.template).toBe(template);
    expect(route.handle).toBe(handle);
  });

  it('forgives one trailing slash and keeps the clean path', () => {
    expect(matchRoute('/products/oud/', '')).toMatchObject({ template: 'product', handle: 'oud', path: '/products/oud' });
  });

  it('decodes an Arabic handle', () => {
    const handle = 'عود-أصلي';
    expect(matchRoute(`/products/${encodeURIComponent(handle)}`, '')).toMatchObject({ template: 'product', handle });
  });

  it.each([
    '/nope',
    '/products',
    '/products/',
    '/products/a/b',
    '/collections/a/b',
    '/pages',
    '/cart/extra',
    '/products/%E0%A4%A',
    '/products/a%2Fb',
    '/products/a%00b',
    `/products/${'x'.repeat(300)}`,
    '//products/oud',
    '/Products/oud',
  ])('%s is the 404 template', (path) => {
    expect(matchRoute(path, '')).toMatchObject({ template: '404', handle: undefined });
  });

  it('lets only q and page through, sorted, and cleans them', () => {
    expect(matchRoute('/search', 'utm_source=x&q=%20oud%20&page=2&__proto__=1&q=second').query).toEqual({ page: '2', q: 'oud' });
    expect(Object.keys(matchRoute('/search', 'z=1&q=a&page=3').query)).toEqual(['page', 'q']);
  });

  it.each(['page=0', 'page=-1', 'page=abc', 'page=1.5', 'page=', 'page=99999999999999999999', 'q=', 'q=%20%20'])(
    'drops the bad value in %s',
    (search) => {
      expect(matchRoute('/search', search).query).toEqual({});
    },
  );

  it('cuts a very long search term', () => {
    expect(matchRoute('/search', `q=${'a'.repeat(1000)}`).query.q).toHaveLength(200);
  });

  it('names what the head needs to know about a handle route', () => {
    expect(matchRoute('/products/x', '').subject).toBe('product');
    expect(matchRoute('/collections/x', '').subject).toBe('collection');
    expect(matchRoute('/pages/x', '').subject).toBe('page');
    expect(matchRoute('/', '').subject).toBeUndefined();
  });
});

describe('storefrontCsp', () => {
  it('is the policy of spec 11.3, character for character', () => {
    expect(storefrontCsp({ scheme: 'https', platformDomain: 'arabfy.com', storesDomain: 'arabfy.store' })).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' https://media.arabfy.store; font-src 'self'; connect-src 'self'; " +
        "form-action 'self' https://checkout.arabfy.store; base-uri 'none'; frame-src 'none'; " +
        "worker-src 'none'; object-src 'none'; frame-ancestors https://arabfy.com",
    );
  });

  it('carries the port when the origin has one', () => {
    const csp = storefrontCsp({ scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost', port: 8443 });
    expect(csp).toContain('http://media.stores.localhost:8443;');
    expect(csp).toContain('frame-ancestors http://arabfy.localhost:8443');
  });
});

describe('buildContentForHeader', () => {
  const urls = { scheme: 'https', platformDomain: 'arabfy.com', storesDomain: 'arabfy.store' } as const;
  const base = {
    urls,
    subdomain: 'alpha-shop',
    locale: 'en',
    shopName: 'Alpha Shop',
    path: '/products/oud',
    subject: undefined,
    noindex: false,
  } as const;

  it('writes title, description, canonical, Open Graph and the language links', () => {
    const head = buildContentForHeader({
      ...base,
      subject: { title: 'Genuine Oud', description: 'About   oud\nfor you', imageSrc: '/m/oud.jpg', kind: 'product' },
    });
    expect(head).toContain('<title>Genuine Oud | Alpha Shop</title>');
    expect(head).toContain('<meta name="description" content="About oud for you">');
    expect(head).toContain('<link rel="canonical" href="https://alpha-shop.arabfy.store/products/oud">');
    expect(head).toContain('<meta property="og:title" content="Genuine Oud">');
    expect(head).toContain('<meta property="og:description" content="About oud for you">');
    expect(head).toContain('<meta property="og:type" content="product">');
    expect(head).toContain('<meta property="og:url" content="https://alpha-shop.arabfy.store/products/oud">');
    expect(head).toContain('<meta property="og:site_name" content="Alpha Shop">');
    expect(head).toContain('<meta property="og:locale" content="en_US">');
    expect(head).toContain('<meta property="og:image" content="https://alpha-shop.arabfy.store/m/oud.jpg">');
    expect(head).toContain('<link rel="alternate" hreflang="en" href="https://alpha-shop.arabfy.store/products/oud">');
    expect(head).toContain('<link rel="alternate" hreflang="x-default" href="https://alpha-shop.arabfy.store/products/oud">');
    expect(head).not.toContain('noindex');
  });

  it('is the shop name alone on the home page, with no image tag without an image', () => {
    const head = buildContentForHeader({ ...base, path: '/', locale: 'ar', shopName: 'متجر ألفا' });
    expect(head).toContain('<title>متجر ألفا</title>');
    expect(head).toContain('<link rel="canonical" href="https://alpha-shop.arabfy.store/">');
    expect(head).toContain('<meta property="og:locale" content="ar_AR">');
    expect(head).toContain('<meta property="og:type" content="website">');
    expect(head).not.toContain('og:image');
    expect(head).not.toContain('name="description"');
  });

  it('escapes everything it prints', () => {
    const head = buildContentForHeader({
      ...base,
      shopName: '"><script>alert(1)</script>',
      subject: { title: '<b>x</b> & "y"', description: "it's <i>", imageSrc: undefined, kind: 'product' },
    });
    expect(head).not.toContain('<script>');
    expect(head).not.toContain('<b>');
    expect(head).toContain('&lt;b&gt;x&lt;/b&gt; &amp; &quot;y&quot;');
  });

  it('cuts a long description at 160 characters', () => {
    const head = buildContentForHeader({ ...base, subject: { title: 't', description: 'w'.repeat(500), imageSrc: undefined, kind: 'product' } });
    expect(head).toContain(`<meta name="description" content="${'w'.repeat(160)}">`);
  });

  it('asks the engines to stay away when the store is not open to them', () => {
    expect(buildContentForHeader({ ...base, noindex: true })).toContain('<meta name="robots" content="noindex">');
  });

  it('never prints an image address that leaves the platform', () => {
    const head = buildContentForHeader({
      ...base,
      subject: { title: 't', description: '', imageSrc: 'https://evil.example/x.png', kind: 'product' },
    });
    expect(head).not.toContain('og:image');
    expect(head).not.toContain('evil.example');
  });
});

function counting(sizes: Record<string, number>): { loads: string[]; load: (store: string, version: string) => Promise<Record<string, string> | undefined> } {
  const loads: string[] = [];
  return {
    loads,
    load: (store, version) => {
      loads.push(`${store}/${version}`);
      const size = sizes[version];
      return Promise.resolve(size === undefined ? undefined : { 'layout/theme.liquid': 'x'.repeat(size) });
    },
  };
}

describe('createThemeFileCache', () => {
  it('loads a version once, however many ask, even at the same moment', async () => {
    const source = counting({ v1: 10 });
    const cache = createThemeFileCache(source.load, { maxBytes: 1000 });
    const [a, b] = await Promise.all([cache.get('s', 'v1'), cache.get('s', 'v1')]);
    await cache.get('s', 'v1');
    expect(a).toBe(b);
    expect(source.loads).toEqual(['s/v1']);
  });

  it('keeps versions of two stores apart', async () => {
    const source = counting({ v1: 10 });
    const cache = createThemeFileCache(source.load, { maxBytes: 1000 });
    await cache.get('s1', 'v1');
    await cache.get('s2', 'v1');
    expect(source.loads).toEqual(['s1/v1', 's2/v1']);
  });

  it('stays under its size bound, dropping the version used longest ago', async () => {
    const source = counting({ v1: 400, v2: 400, v3: 400 });
    const cache = createThemeFileCache(source.load, { maxBytes: 1000 });
    await cache.get('s', 'v1');
    await cache.get('s', 'v2');
    await cache.get('s', 'v1'); // v1 is now the newest, v2 the oldest
    await cache.get('s', 'v3'); // over the bound: v2 goes
    expect(cache.bytes()).toBeLessThanOrEqual(1000);
    await cache.get('s', 'v1');
    expect(source.loads).toEqual(['s/v1', 's/v2', 's/v3']);
    await cache.get('s', 'v2');
    expect(source.loads).toEqual(['s/v1', 's/v2', 's/v3', 's/v2']);
  });

  it('does not keep a theme larger than the whole bound, and still returns it', async () => {
    const source = counting({ big: 5000 });
    const cache = createThemeFileCache(source.load, { maxBytes: 1000 });
    expect(await cache.get('s', 'big')).toBeDefined();
    expect(cache.bytes()).toBe(0);
  });

  it('does not remember a missing version, so it can appear later', async () => {
    const sizes: Record<string, number> = {};
    const source = counting(sizes);
    const cache = createThemeFileCache(source.load, { maxBytes: 1000 });
    expect(await cache.get('s', 'late')).toBeUndefined();
    sizes.late = 5;
    expect(await cache.get('s', 'late')).toBeDefined();
  });

  it('does not remember a failed load', async () => {
    let fail = true;
    const cache = createThemeFileCache(
      () => (fail ? Promise.reject(new Error('down')) : Promise.resolve({ 'a.json': '{}' })),
      { maxBytes: 1000 },
    );
    await expect(cache.get('s', 'v')).rejects.toThrow('down');
    fail = false;
    expect(await cache.get('s', 'v')).toEqual({ 'a.json': '{}' });
  });
});
