// A product linked from a collection page: the `within` filter writes
// `/collections/<collection>/products/<product>` (Shopify's address, which the
// base theme's cards use), so the storefront must answer it, with the product,
// and keep the product's own address as the canonical one.
import { describe, expect, it } from 'vitest';
import { matchRoute } from '../../src/modules/themes/application/storefront/routes.ts';

describe('the address of a product seen from a collection', () => {
  it('is the product page, whose clean path is the product own', () => {
    expect(matchRoute('/collections/perfumes/products/oud', '')).toEqual({
      template: 'product',
      handle: 'oud',
      subject: 'product',
      path: '/products/oud',
      query: {},
    });
  });

  it('decodes the handle of the product and writes the clean path encoded, once', () => {
    const handle = 'عطر الشتاء';
    const route = matchRoute(`/collections/all/products/${encodeURIComponent(handle)}/`, '');
    expect(route).toMatchObject({ template: 'product', handle, subject: 'product', path: `/products/${encodeURIComponent(handle)}` });
  });

  it('is still not found when anything else is in the way: no handle, a bad one, another depth, or another word', () => {
    for (const path of [
      '/collections/perfumes/products',
      '/collections/perfumes/products/',
      '/collections//products/oud',
      '/collections/perfumes/products/a/b',
      '/collections/perfumes/items/oud',
      '/collections/perfumes/products/%00',
      '/collections/perfumes/products/%E0%A4%A',
      '/collections/%2e%2e/products/oud/x',
      '/pages/about/products/oud',
    ]) {
      expect(matchRoute(path, '').template, path).toBe('404');
    }
  });
});
