// THM-27 (spec 18.5, 11.2): the catalog is a MINOR addition to contract 1. The number stays 1 and the minor is counted; every
// field the renderer added is written down in docs/spec/theme-liquid.md; a theme written before the addition renders unchanged;
// and the three starter themes and the base theme show what the catalog now carries and still pass the gate.
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONTRACT_MINOR, CONTRACT_VERSION } from '../../src/modules/themes/domain/contract.ts';
import { startCartHarness } from './cart-kit.ts';
import { seedProduct, type SeededStore } from './db-seed.ts';
import { baseThemeFiles, storeHost, type Harness } from './storefront-kit.ts';

let h: Harness;
let legacy: SeededStore;

/** A product template as a theme wrote it before the catalog grew: it reads only the first fields of a product. */
const LEGACY_PRODUCT = `<main><h1>{{ product.title }}</h1><p class="price">{{ product.price | money }}</p>
{% for variant in product.variants %}<span class="v">{{ variant.title }} {{ variant.sku }} {{ variant.available }}</span>{% endfor %}
{% form 'cart_add', product %}<input type="hidden" name="id" value="{{ product.selected_or_first_available_variant.id }}"><input type="number" name="quantity" value="1" min="1"><button type="submit">{{ 'product.add_to_cart' | t }}</button>{% endform %}</main>`;

beforeAll(async () => {
  h = await startCartHarness();
  const files = { ...(await baseThemeFiles()) };
  files['templates/product.json'] = JSON.stringify({ sections: { main: { type: 'legacy-product', settings: {} } }, order: ['main'] });
  files['sections/legacy-product.liquid'] = `${LEGACY_PRODUCT}\n{% schema %}{"name":{"ar":"منتج قديم","en":"Legacy product"},"settings":[]}{% endschema %}`;
  legacy = await h.seedLiveStore('legacy-shop', { files });
  await seedProduct(h.td, legacy.id, { handle: 'plain', titleEn: 'Plain', titleAr: 'عادي', variants: [{ price: 1500, sku: 'P-1', available: 3 }] });
});

afterAll(async () => {
  await h.close();
});

describe('THM-27: the contract grows by a minor, and an older theme does not notice', () => {
  it('keeps the contract at 1 and counts the first addition', () => {
    expect(CONTRACT_VERSION).toBe(1);
    expect(CONTRACT_MINOR).toBe(1);
  });

  it('writes every addition down in the contract reference, under the minor it came with', async () => {
    const doc = await readFile(new URL('../../docs/spec/theme-liquid.md', import.meta.url), 'utf8');
    expect(doc).toContain('إضافات العقد 1 (الإصدار الصغير 1');
    const fields = [
      'brand', 'tags', 'attributes', 'attribute.<key>', 'addon_groups', 'has_addons', 'preorder', 'preorder_expected_on', 'sold_by_weight', 'unit',
      'quantity_step', 'min_quantity', 'max_quantity', 'barcode', 'weight', 'parent', 'children', 'filters', 'addons[]', 'note', 'filter.<key>', 'addons_changed',
    ];
    for (const field of fields) expect(doc, field).toContain(`\`${field}\``);
  });

  it('renders a theme written before the addition as it always did, with the new data in the store', async () => {
    const response = await h.get(storeHost('legacy-shop'), '/products/plain?lang=en');
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('<h1>Plain</h1>');
    expect(response.body).toMatch(/class="price"[^>]*>[^<]*15/u);
    expect(response.body).toContain('P-1');
    expect(response.body).toContain('name="quantity"');
    expect(response.body).not.toContain('addons[]');
  });

  it('adds to the cart from that theme with no add-on and no note, as before', async () => {
    const product = await h.td.admin.query<{ id: string }>('SELECT v.id FROM catalog_variants v JOIN catalog_products p ON p.id = v.product_id WHERE p.handle = $1 AND p.store_id = $2', ['plain', legacy.id]);
    const posted = await h.app.inject({
      method: 'POST',
      url: '/cart/add',
      headers: { host: storeHost('legacy-shop'), 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ form_type: 'cart_add', id: product.rows[0]?.id ?? '', quantity: '2' }).toString(),
    });
    expect(posted.statusCode).toBe(303);
    const cart = await h.get(storeHost('legacy-shop'), '/cart.json', { cookie: String(posted.headers['set-cookie']).split(';')[0] ?? '' });
    expect(JSON.parse(cart.body)).toMatchObject({ cart: { itemCount: 2 } });
  });

  it('keeps all three starter themes showing the new data: each has the add-ons snippet and the note field', async () => {
    for (const theme of ['base', 'restaurant', 'boutique']) {
      const snippet = await readFile(new URL(`../../themes/${theme}/snippets/product-addons.liquid`, import.meta.url), 'utf8');
      expect(snippet, theme).toContain('addons[]');
      expect(snippet, theme).toContain('name="note"');
      const product = await readFile(new URL(`../../themes/${theme}/sections/main-product.liquid`, import.meta.url), 'utf8');
      expect(product, theme).toContain("render 'product-addons'");
      expect(product, theme).toContain('product.min_quantity');
      const cart = await readFile(new URL(`../../themes/${theme}/sections/main-cart.liquid`, import.meta.url), 'utf8');
      expect(cart, theme).toContain('item.addons');
    }
  });
});
