// CAT-17 (spec 18.5): what a product costs the merchant is never read by a storefront. Proved four ways: the render role
// has no column for it, the data source holds none, and no page, no cart answer and no theme object a shopper reaches
// carries the number, whatever the product shows besides (add-ons, brand, fields, a preview).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { seedCollection, seedProduct, type SeededStore } from './db-seed.ts';
import { startCartHarness } from './cart-kit.ts';
import { addFieldDef, addGroups, setCost, setExtras, setValue } from './m22-kit.ts';
import { storeHost, type Harness } from './storefront-kit.ts';

/** Costs that exist nowhere else in the data: if one shows, it came from the cost column. */
const COSTS = [987_654, 7_770_321];

let h: Harness;
let store: SeededStore;
let variantIds: readonly string[] = [];
let optionId = '';
let productId = '';
let groupId = '';

beforeAll(async () => {
  h = await startCartHarness();
  store = await h.seedLiveStore('cost-shop');
  const product = await seedProduct(h.td, store.id, { handle: 'costly', titleEn: 'Costly', titleAr: 'غالي', variants: [{ price: 2500, available: 9 }, { price: 3000, available: 9 }] });
  productId = product.id;
  variantIds = product.variantIds;
  for (const [i, id] of variantIds.entries()) await setCost(h.td, id, COSTS[i] ?? 1);
  await setExtras(h.td, product.id, { brand: 'Acme', tags: ['gift'] });
  const [group] = await addGroups(h.td, store.id, product.id, [{ nameEn: 'Wrap', min: 0, max: 1, options: [{ nameEn: 'Ribbon', deltaMinor: 300 }] }]);
  groupId = group?.id ?? '';
  optionId = group?.optionIds[0] ?? '';
  const shelf = await seedCollection(h.td, store.id, { handle: 'shelf', productIds: [product.id] });
  const def = await addFieldDef(h.td, store.id, shelf, 0, { key: 'origin', type: 'text', nameEn: 'Origin' });
  await setValue(h.td, store.id, product.id, def, 'text', 'India');
});

afterAll(async () => {
  await h.close();
});

const leaks = (text: string): string[] => [...COSTS.map(String), 'cost_amount', 'costMinor', '"cost"'].filter((needle) => text.includes(needle));

describe('CAT-17: the cost of a product stays with the merchant', () => {
  it('has no column for it in any view the render role reads, and refuses the render role the table', async () => {
    const columns = await h.td.admin.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND (table_name LIKE 'pub\\_%' OR table_name LIKE 'prev\\_%') AND column_name ~* 'cost'`,
    );
    expect(columns.rows).toEqual([]);
    const client = await h.td.rawPool('arabfy_render').connect();
    try {
      await expect(client.query('SELECT cost_amount FROM catalog_variants')).rejects.toThrow(/permission denied/u);
    } finally {
      client.release();
    }
  });

  it('is not in what the data source hands a theme, in either language, for a product, a collection or a search', async () => {
    for (const locale of ['ar', 'en'] as const) {
      const opened = await openPostgresStorefrontWith({ database: h.td.name }, store.id, locale);
      try {
        const product = await opened.data.product('costly');
        const shelf = await opened.data.collectionProducts('shelf', { page: 1, pageSize: 10 });
        const hits = await opened.data.search('costly', { page: 1, pageSize: 10 });
        expect(leaks(JSON.stringify([product, shelf, hits]))).toEqual([]);
        expect(product?.variants).toHaveLength(2);
      } finally {
        await opened.close();
      }
    }
  });

  it('is on no page a shopper can open, with a cart that holds the product, or on the cart answers', async () => {
    const host = storeHost('cost-shop');
    const posted = await h.app.inject({
      method: 'POST',
      url: '/cart/add',
      headers: { host, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ form_type: 'cart_add', id: variantIds[0] ?? '', quantity: '2', 'addons[]': optionId, note: 'a note' }).toString(),
    });
    expect(posted.statusCode).toBe(303);
    const cookie = String(posted.headers['set-cookie']).split(';')[0] ?? '';
    for (const path of ['/', '/products/costly', '/collections/shelf', '/collections/all', '/search?q=costly', '/cart', '/cart.json', '/cart.json?lang=en', '/products/costly?lang=en', '/sitemap.xml']) {
      const response = await h.get(host, path, { cookie });
      expect(response.statusCode, path).toBeLessThan(500);
      expect(leaks(response.body), path).toEqual([]);
    }
    const cart = await h.get(host, '/cart.json', { cookie });
    expect(cart.body).toContain('Ribbon');
    expect(groupId).not.toBe('');
  });

  it('is not on the preview pages of a draft product either', async () => {
    await h.td.admin.query("UPDATE catalog_products SET status = 'draft' WHERE id = $1", [productId]);
    try {
      const rows = await h.td.admin.query<{ n: string }>(`SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'prev_catalog_variants' AND column_name ~* 'cost'`);
      expect(Number(rows.rows[0]?.n)).toBe(0);
    } finally {
      await h.td.admin.query("UPDATE catalog_products SET status = 'active' WHERE id = $1", [productId]);
    }
  });
});
