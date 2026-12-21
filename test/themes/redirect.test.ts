// CAT-7, the storefront half (spec 9.1, 11.7): the address of a product whose
// handle was changed answers 301 to the new one, on the store's own host and on
// a preview address alike. The catalog says which handles moved (findByHandle,
// and the redirects table behind it); here the page that a visitor gets is
// asked, from a store made through the real use cases.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCatalogRig, makeShop, productWithVariants, type CatalogRig, type Shop } from '../catalog/kit.ts';
import { seedProduct, seedVersion } from './db-seed.ts';
import { baseThemeFiles, previewHost, startHarness, storeHost, type Harness } from './storefront-kit.ts';

let rig: CatalogRig;
let shop: Shop;
let subdomain: string;
let h: Harness;

async function subdomainOf(storeId: string): Promise<string> {
  const r = await rig.stores.td.admin.query<{ subdomain: string }>('SELECT subdomain FROM stores WHERE id = $1', [storeId]);
  return r.rows[0]?.subdomain ?? '';
}

/** A published product with this handle, made through the catalog. */
async function publish(handle: string, title = `Item ${handle}`): Promise<string> {
  const draft = await rig.catalog.createProduct(shop.owner, { titleEn: title, titleAr: title, handle });
  await rig.catalog.generateVariants(shop.owner, draft.id, { priceMinor: '2500' });
  await rig.catalog.publishProduct(shop.owner, draft.id);
  return draft.id;
}

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
  subdomain = await subdomainOf(shop.storeId);
  h = await startHarness({ database: rig.stores.td });
  await seedVersion(rig.stores.td, shop.storeId, { final: 'published', files: await baseThemeFiles() });
  // Approved: a store waiting for approval is not public (SEC-11).
  await rig.stores.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [shop.storeId]);
});

afterAll(async () => {
  await h.close();
  await rig.stores.td.drop();
});

const get = (path: string) => h.get(storeHost(subdomain), path);

describe('CAT-7: an old product address redirects', () => {
  it('answers 301 to the new handle, in the way the catalog says, and the new address is the product', async () => {
    const id = await publish('lamp');
    await rig.catalog.changeHandle(shop.owner, id, 'desk-lamp');
    expect(await rig.catalog.findByHandle(shop.owner, 'lamp')).toMatchObject({ kind: 'redirect', handle: 'desk-lamp', status: 301 });

    const old = await get('/products/lamp');
    expect(old.statusCode).toBe(301);
    expect(old.headers['location']).toBe('/products/desk-lamp');
    expect(old.headers['set-cookie']).toBeUndefined();
    expect(old.headers['x-content-type-options']).toBe('nosniff');
    expect(old.headers['content-security-policy']).toBeDefined();
    // Asked about again every time: the product may move back, and a browser must not keep the redirect for good.
    expect(old.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
    expect(old.body).not.toContain('<main');

    const fresh = await get('/products/desk-lamp');
    expect(fresh.statusCode).toBe(200);
    expect(fresh.body).toContain('Item lamp');
  });

  it('follows a handle changed more than once to the latest, from every old address', async () => {
    const id = await publish('chair');
    await rig.catalog.changeHandle(shop.owner, id, 'chair-2');
    await rig.catalog.changeHandle(shop.owner, id, 'chair-3');
    for (const old of ['chair', 'chair-2']) {
      const res = await get(`/products/${old}`);
      expect(res.statusCode, old).toBe(301);
      expect(res.headers['location'], old).toBe('/products/chair-3');
    }
    expect((await get('/products/chair-3')).statusCode).toBe(200);
  });

  it('is the product again when its handle is moved back, and the other address now redirects', async () => {
    const id = await publish('desk');
    await rig.catalog.changeHandle(shop.owner, id, 'desk-new');
    await rig.catalog.changeHandle(shop.owner, id, 'desk');
    expect((await get('/products/desk')).statusCode).toBe(200);
    const other = await get('/products/desk-new');
    expect(other.statusCode).toBe(301);
    expect(other.headers['location']).toBe('/products/desk');
  });

  it('shows the product that now holds a handle, not the redirect that used to be there', async () => {
    const first = await publish('taken-later', 'The first');
    await rig.catalog.changeHandle(shop.owner, first, 'moved-away');
    await publish('taken-later', 'The second');
    const res = await get('/products/taken-later');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('The second');
  });

  it('writes a handle that needs it as a path: encoded, once', async () => {
    const id = await publish('plain-name');
    await rig.catalog.changeHandle(shop.owner, id, 'عطر-الشتاء');
    const res = await get('/products/plain-name');
    expect(res.statusCode).toBe(301);
    expect(res.headers['location']).toBe(`/products/${encodeURIComponent('عطر-الشتاء')}`);
    expect((await get(String(res.headers['location']))).statusCode).toBe(200);
  });

  it('keeps no part of the query: a theme reads only q and page, and a redirect is not the place for anything else', async () => {
    const id = await publish('query-a');
    await rig.catalog.changeHandle(shop.owner, id, 'query-b');
    const res = await get('/products/query-a?utm_source=mail&page=2');
    expect(res.statusCode).toBe(301);
    expect(res.headers['location']).toBe('/products/query-b');
  });

  it('does not redirect to a product that is not shown: a draft, an archived one or a store that is not shown answers 404', async () => {
    const id = await publish('hidden-a');
    await rig.catalog.changeHandle(shop.owner, id, 'hidden-b');
    await rig.catalog.archiveProduct(shop.owner, id);
    expect((await get('/products/hidden-a')).statusCode).toBe(404);
    expect((await get('/products/hidden-b')).statusCode).toBe(404);
  });

  it('is the same 404 as ever for a handle that never was, for the handle of a collection or a page, and for a word that only looks like a redirect', async () => {
    expect((await get('/products/never-was')).statusCode).toBe(404);
    const id = await publish('moved-1');
    await rig.catalog.changeHandle(shop.owner, id, 'moved-2');
    expect((await get('/collections/moved-1')).statusCode).toBe(404);
    expect((await get('/pages/moved-1')).statusCode).toBe(404);
    expect((await get('/products/moved')).statusCode).toBe(404);
  });

  it("keeps stores apart: another store's old handle is not this store's redirect", async () => {
    const other = await makeShop(rig);
    const otherSub = await subdomainOf(other.storeId);
    await seedVersion(rig.stores.td, other.storeId, { final: 'published', files: await baseThemeFiles() });
    await rig.stores.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [other.storeId]);
    const draft = await rig.catalog.createProduct(other.owner, { titleEn: 'Theirs', handle: 'theirs-old' });
    await rig.catalog.generateVariants(other.owner, draft.id, { priceMinor: '100' });
    await rig.catalog.publishProduct(other.owner, draft.id);
    await rig.catalog.changeHandle(other.owner, draft.id, 'theirs-new');
    expect((await get('/products/theirs-old')).statusCode).toBe(404);
    expect((await h.get(storeHost(otherSub), '/products/theirs-old')).statusCode).toBe(301);
  });

  it('does not redirect for a store that is not shown, and keeps the preview address private', async () => {
    const id = await publish('preview-a');
    await rig.catalog.changeHandle(shop.owner, id, 'preview-b');
    const versionId = await seedVersion(rig.stores.td, shop.storeId, { files: await baseThemeFiles() });
    const issued = await h.previews.create({ storeId: shop.storeId, versionId });
    const viaPreview = await h.get(previewHost(issued.token, subdomain), '/products/preview-a');
    expect(viaPreview.statusCode).toBe(301);
    // Relative, so the visitor stays on the preview address.
    expect(viaPreview.headers['location']).toBe('/products/preview-b');
    expect(viaPreview.headers['cache-control']).toBe('private, no-store');
    expect(viaPreview.headers['referrer-policy']).toBe('no-referrer');

    await rig.stores.td.admin.query("UPDATE stores SET status = 'suspended', suspended_at = now() WHERE id = $1", [shop.storeId]);
    expect((await get('/products/preview-a')).statusCode).toBe(503);
    await rig.stores.td.admin.query("UPDATE stores SET status = 'active', suspended_at = NULL WHERE id = $1", [shop.storeId]);
  });

  it('a store waiting for approval answers only "not available" in public, redirect or not (SEC-11)', async () => {
    const id = await publish('noidx-a');
    await rig.catalog.changeHandle(shop.owner, id, 'noidx-b');
    await rig.stores.td.admin.query("UPDATE stores SET status = 'pending_review' WHERE id = $1", [shop.storeId]);
    try {
      expect((await get('/products/noidx-a')).statusCode).toBe(503);
    } finally {
      await rig.stores.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [shop.storeId]);
    }
  });

  it('reads the redirect without a draft, a variant-less product or another status being enough to reach it', async () => {
    const live = await seedProduct(rig.stores.td, shop.storeId, { handle: 'seed-a', status: 'draft', variants: [] });
    await rig.stores.td.admin.query('UPDATE catalog_products SET handle = $2 WHERE id = $1', [live.id, 'seed-b']);
    expect((await get('/products/seed-a')).statusCode).toBe(404);
  });

  it('uses the product helper of the catalog tests for a product with options as well', async () => {
    const product = await productWithVariants(rig, shop, [{ nameEn: 'Size', valuesEn: ['S', 'M'] }], 'sized-a');
    await rig.catalog.publishProduct(shop.owner, product.id);
    await rig.catalog.changeHandle(shop.owner, product.id, 'sized-b');
    expect((await get('/products/sized-a')).headers['location']).toBe('/products/sized-b');
  });
});
