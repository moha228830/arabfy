// The panel's addresses: `/panel/#/stores/<id>/<area>/...`. A hash, so the server serves one file
// and the page's own routes are never shadowed.
import { describe, expect, it } from 'vitest';
import { hashOf, parseHash, type Route } from '../../apps/panel/src/lib/router.ts';

const S = '0193b1de-aaaa-7bbb-8ccc-0123456789ab';

const CASES: readonly (readonly [string, Route])[] = [
  ['#/', { screen: 'stores' }],
  [`#/stores/${S}`, { screen: 'home', storeId: S }],
  [`#/stores/${S}/products`, { screen: 'products', storeId: S }],
  [`#/stores/${S}/products/new`, { screen: 'product-new', storeId: S }],
  [`#/stores/${S}/products/p_1`, { screen: 'product', storeId: S, productId: 'p_1' }],
  [`#/stores/${S}/products/p_1/stock/v_2`, { screen: 'stock-history', storeId: S, productId: 'p_1', variantId: 'v_2' }],
  [`#/stores/${S}/collections`, { screen: 'collections', storeId: S }],
  [`#/stores/${S}/content`, { screen: 'content', storeId: S }],
  [`#/stores/${S}/content/_new`, { screen: 'type-new', storeId: S }],
  [`#/stores/${S}/content/branch`, { screen: 'entries', storeId: S, handle: 'branch' }],
  [`#/stores/${S}/content/branch/edit`, { screen: 'type-edit', storeId: S, handle: 'branch' }],
  [`#/stores/${S}/content/branch/entries/new`, { screen: 'entry-new', storeId: S, handle: 'branch' }],
  [`#/stores/${S}/content/branch/entries/e-9`, { screen: 'entry', storeId: S, handle: 'branch', entryId: 'e-9' }],
  [`#/stores/${S}/submissions`, { screen: 'submissions', storeId: S }],
  [`#/stores/${S}/media`, { screen: 'media', storeId: S }],
  [`#/stores/${S}/orders`, { screen: 'orders', storeId: S }],
  [`#/stores/${S}/orders/to-collect`, { screen: 'to-collect', storeId: S }],
  [`#/stores/${S}/orders/o_1`, { screen: 'order', storeId: S, orderId: 'o_1' }],
  [`#/stores/${S}/orders/o_1/sheet`, { screen: 'order-sheet', storeId: S, orderId: 'o_1' }],
  [`#/stores/${S}/settings`, { screen: 'sales-settings', storeId: S }],
  [`#/stores/${S}/discounts`, { screen: 'discounts', storeId: S }],
  [`#/stores/${S}/shipping`, { screen: 'shipping', storeId: S }],
  [`#/stores/${S}/payment`, { screen: 'payment', storeId: S }],
  [`#/stores/${S}/staff`, { screen: 'staff', storeId: S }],
  ['#/invite/inv_abc-DEF_123', { screen: 'invite', token: 'inv_abc-DEF_123' }],
  [`#/stores/${S}/general`, { screen: 'store-settings', storeId: S }],
  [`#/stores/${S}/low-stock`, { screen: 'low-stock', storeId: S }],
  // The cards of the home open the orders list already filtered.
  [`#/stores/${S}/orders?show=pending`, { screen: 'orders', storeId: S, preset: 'pending' }],
  [`#/stores/${S}/orders?show=late`, { screen: 'orders', storeId: S, preset: 'late' }],
  [`#/stores/${S}/orders?show=collected`, { screen: 'orders', storeId: S, preset: 'collected' }],
];

describe('the customizer address', () => {
  it('carries the preview bar word, and only publish or discard', () => {
    expect(parseHash('#/stores/abc/customize?confirm=publish')).toEqual({ screen: 'customize', storeId: 'abc', confirm: 'publish' });
    expect(parseHash('#/stores/abc/customize?confirm=discard')).toEqual({ screen: 'customize', storeId: 'abc', confirm: 'discard' });
    expect(parseHash('#/stores/abc/customize?confirm=delete')).toEqual({ screen: 'customize', storeId: 'abc' });
    expect(parseHash('#/stores/abc/customize')).toEqual({ screen: 'customize', storeId: 'abc' });
  });
});

describe('parseHash and hashOf', () => {
  for (const [hash, route] of CASES) {
    it(`reads ${hash}`, () => {
      expect(parseHash(hash)).toEqual(route);
    });
    it(`writes ${hash}`, () => {
      expect(hashOf(route)).toBe(hash);
    });
  }

  it('treats an empty hash and a bare # as the stores list', () => {
    expect(parseHash('')).toEqual({ screen: 'stores' });
    expect(parseHash('#')).toEqual({ screen: 'stores' });
  });

  it('ignores a trailing slash', () => {
    expect(parseHash(`#/stores/${S}/products/`)).toEqual({ screen: 'products', storeId: S });
  });

  it('says not-found for what it does not know, and for an id with a character an id never has', () => {
    for (const hash of ['#/nope', `#/stores/${S}/nope`, '#/stores/a b/products', `#/stores/${S}/products/a/b`, `#/stores/${S}/content/Bad Handle`, '#/stores//products', `#/stores/${S}/content/x/entries`, `#/stores/${S}/orders/o_1/nope`, `#/stores/${S}/orders/a/b/c`, `#/stores/${S}/settings/x`]) {
      expect(parseHash(hash), hash).toEqual({ screen: 'notFound' });
    }
  });

  it('does not know a preset it was not given, and ignores one on a screen that has no use for it', () => {
    expect(parseHash(`#/stores/${S}/orders?show=whatever`)).toEqual({ screen: 'orders', storeId: S });
    expect(parseHash(`#/stores/${S}/orders?other=1`)).toEqual({ screen: 'orders', storeId: S });
    expect(parseHash(`#/stores/${S}/products?show=late`)).toEqual({ screen: 'products', storeId: S });
    expect(parseHash(`#/stores/${S}/general/x`)).toEqual({ screen: 'notFound' });
  });

  it('keeps an Arabic or encoded id out: ids are plain', () => {
    expect(parseHash(`#/stores/${S}/products/%D9%85`)).toEqual({ screen: 'notFound' });
  });
});
