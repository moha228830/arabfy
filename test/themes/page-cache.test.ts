// The page cache's own rules (spec 11.6): bounded by bytes, the oldest leaves
// first, a key tells requests apart that must not share a page.
import { describe, expect, it } from 'vitest';
import { createPageCache, pageCacheKey, type PageKeyParts } from '../../src/modules/themes/application/storefront/page-cache.ts';
import type { PageResponse } from '../../src/modules/themes/application/storefront/types.ts';

function page(html: string): PageResponse {
  return { kind: 'page', status: 200, html, cache: 'revalidate', preview: false, noindex: false, etag: undefined, retryAfterSeconds: undefined, location: undefined, engine: undefined };
}

const base: PageKeyParts = { storeId: 's1', revision: 4, subdomain: 'shop', language: undefined, pendingReview: false, path: '/products/oud', query: {} };

describe('the page cache key', () => {
  it('is the same for the same request, whatever order the query was built in', () => {
    expect(pageCacheKey({ ...base, query: { page: '2', q: 'oud' } })).toBe(pageCacheKey({ ...base, query: { q: 'oud', page: '2' } }));
  });

  it.each([
    ['store', { storeId: 's2' }],
    ['revision', { revision: 5 }],
    ['host', { subdomain: 'other' }],
    ['language', { language: 'en' as const }],
    ['approval status', { pendingReview: true }],
    ['path', { path: '/products/ud' }],
    ['query', { query: { page: '2' } }],
  ] as const)('differs when the %s differs', (_name, change) => {
    expect(pageCacheKey({ ...base, ...change })).not.toBe(pageCacheKey(base));
  });

  it('cannot be forged by a path that looks like another part', () => {
    expect(pageCacheKey({ ...base, path: '/a","b', query: {} })).not.toBe(pageCacheKey({ ...base, path: '/a', query: { b: '' } }));
  });
});

describe('the page cache', () => {
  it('returns what was stored, and nothing for a key it does not hold', () => {
    const cache = createPageCache({ maxBytes: 10_000 });
    cache.set('a', page('<p>a</p>'));
    expect(cache.get('a')?.html).toBe('<p>a</p>');
    expect(cache.get('b')).toBeUndefined();
  });

  it('evicts the oldest entries first when the bytes run out, and never holds more than its bound', () => {
    const cache = createPageCache({ maxBytes: 3 * 1000 });
    const body = 'x'.repeat(700);
    for (const key of ['one', 'two', 'three', 'four']) cache.set(key, page(body));
    // 700 bytes of page plus the overhead of an entry: two fit in 3000, a third does not.
    expect(cache.get('one')).toBeUndefined();
    expect(cache.get('two')).toBeUndefined();
    expect(cache.get('three')).toBeDefined();
    expect(cache.get('four')).toBeDefined();
  });

  it('does not store a page that alone is larger than the whole cache, and keeps what it has', () => {
    const cache = createPageCache({ maxBytes: 2_000 });
    cache.set('small', page('ok'));
    cache.set('huge', page('x'.repeat(5_000)));
    expect(cache.get('huge')).toBeUndefined();
    expect(cache.get('small')).toBeDefined();
  });

  it('replacing a key does not count its bytes twice', () => {
    const cache = createPageCache({ maxBytes: 3_000 });
    for (let i = 0; i < 50; i += 1) cache.set('same', page('y'.repeat(900)));
    expect(cache.get('same')).toBeDefined();
    cache.set('other', page('z'.repeat(900)));
    expect(cache.get('same')).toBeDefined();
    expect(cache.get('other')).toBeDefined();
  });
});
