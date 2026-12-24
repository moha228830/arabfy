// SCL-11 (spec 18.1): a public store page does not vary on the cookie, so a shared cache keeps ONE copy for every
// visitor, and a request that carries a cookie of a person (the cart, the session) is answered `private, no-store`,
// so the one copy a cache keeps can never be that person's. The CDN is told to skip its cache for those cookies
// (docs/ops/cdn.md); this is the origin's half of the pair.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHARED_PAGE_CACHE } from '../../src/kernel/http/shared-cache.ts';
import { COOKIE_KINDS, HOST_PREFIX } from '../../src/kernel/http/cookies.ts';
import { seedShopWithProduct, startCartHarness } from './cart-kit.ts';
import { storeHost, type Harness } from './storefront-kit.ts';

let h: Harness;

const host = storeHost('vary-shop');
const PATHS = ['/', '/products/oud'];

beforeAll(async () => {
  h = await startCartHarness();
  await seedShopWithProduct(h, 'vary-shop');
});

afterAll(async () => {
  await h.close();
});

describe('SCL-11: what a public page says to a shared cache', () => {
  it.each(PATHS)('%s is kept, for everyone, and does not vary on the cookie', async (path) => {
    for (const round of [1, 2]) {
      const res = await h.get(host, path);
      expect(res.statusCode, `round ${String(round)}`).toBe(200);
      expect(res.headers['cache-control']).toBe(SHARED_PAGE_CACHE);
      expect(res.headers['vary'], 'a cookie would split the cache per visitor').toBeUndefined();
      expect(res.headers['set-cookie']).toBeUndefined();
    }
  });

  it('a 304 says the same, and a cookie that is not a person\'s (an analytics id) changes nothing', async () => {
    const first = await h.get(host, '/products/oud');
    const again = await h.get(host, '/products/oud', { 'if-none-match': String(first.headers['etag']), cookie: '_ga=GA1.2.3' });
    expect(again.statusCode).toBe(304);
    expect(again.headers['vary']).toBeUndefined();
    expect(again.headers['cache-control']).toBe(SHARED_PAGE_CACHE);
  });
});

describe('SCL-11: a request that carries a person\'s cookie is private', () => {
  const cookies = COOKIE_KINDS.map((kind) => `${HOST_PREFIX}${kind}=AAAAAAAAAAAAAAAAAAAAAA`);

  it.each(cookies)('%s', async (cookie) => {
    for (const path of PATHS) {
      const res = await h.get(host, path, { cookie });
      expect(res.statusCode, path).toBe(200);
      expect(res.headers['cache-control'], path).toBe('private, no-store');
      expect(res.headers['vary'], path).toBeUndefined();
    }
  });

  it('among other cookies, and on a 304 as well', async () => {
    const first = await h.get(host, '/products/oud');
    const cookie = `_ga=1; ${HOST_PREFIX}cart=AAAAAAAAAAAAAAAAAAAAAA; theme=dark`;
    expect((await h.get(host, '/', { cookie })).headers['cache-control']).toBe('private, no-store');
    const again = await h.get(host, '/products/oud', { 'if-none-match': String(first.headers['etag']), cookie });
    expect(again.headers['cache-control']).toBe('private, no-store');
  });

  it('a page that is not there is not kept either way', async () => {
    const res = await h.get(host, '/products/missing', { cookie: cookies[0] ?? '' });
    expect(res.headers['cache-control']).toBe('private, no-store');
  });
});

