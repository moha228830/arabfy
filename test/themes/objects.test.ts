// THM-8 (spec 11.3, 11.6, 9.2): a theme can not read a product that is a draft,
// the quantity of a stock, or any data of an order or a shopper. Proved three
// ways, for every object a theme can reach:
//   1. through the render role: no table, and views with no such column;
//   2. through the data source: what it returns holds none of them;
//   3. through the objects the template reads: a theme that prints every object
//      and every way to a product it can think of shows none of them, and each
//      object has the fields the contract names and no others.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { THEME_OBJECTS } from '../../src/modules/themes/domain/contract.ts';
import type { ThemeSource } from '../../src/modules/themes/domain/render-types.ts';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { seedCollection, seedContentType, seedEntry, seedPage, seedProduct, seedStore, seedVersion, type SeededStore } from './db-seed.ts';
import { baseThemeFiles, startHarness, storeHost, type Harness } from './storefront-kit.ts';

/** Words and numbers that exist only where a theme must never reach. */
const SECRETS = {
  draftTitle: 'DRAFTTITLEZZ',
  draftBody: 'DRAFTBODYZZ',
  draftSku: 'DRAFTSKUZZ',
  archivedTitle: 'ARCHIVEDTITLEZZ',
  bareTitle: 'BARETITLEZZ',
  hiddenCollection: 'HIDDENSHELFZZ',
  draftEntry: 'DRAFTENTRYZZ',
  draftPage: 'DRAFTPAGEZZ',
  stock: '31337',
  stockSecond: '4242',
  shopperEmail: 'shopper-private@leak.test',
  shopperMessage: 'SHOPPERMESSAGEZZ',
  ownerEmail: 'owner-private@leak.test',
  otherStore: 'OTHERSTOREZZ',
} as const;

let h: Harness;
let store: SeededStore;
let draftId = '';

beforeAll(async () => {
  h = await startHarness();
  const live = await h.seedLiveStore('objects-shop', { files: await dumpTheme() });
  store = live;
  const td = h.td;

  const shown = await seedProduct(td, store.id, { handle: 'shown', titleEn: 'Shown', titleAr: 'ظاهر', variants: [{ available: 31337, sku: 'SKU-SHOWN', price: 2500 }, { available: 0, price: 3000 }, { available: 4242, price: 2800 }], images: [{ src: '/m/shown.png' }] });
  const draft = await seedProduct(td, store.id, { handle: 'draft-one', status: 'draft', titleEn: SECRETS.draftTitle, titleAr: SECRETS.draftTitle, descriptionEn: SECRETS.draftBody, descriptionAr: SECRETS.draftBody, variants: [{ sku: SECRETS.draftSku, available: 31337 }] });
  draftId = draft.id;
  await seedProduct(td, store.id, { handle: 'archived-one', status: 'archived', titleEn: SECRETS.archivedTitle, titleAr: SECRETS.archivedTitle });
  await seedProduct(td, store.id, { handle: 'bare-one', titleEn: SECRETS.bareTitle, titleAr: SECRETS.bareTitle, variants: [] });
  // The product a theme CAN read refers to the one it can not.
  await td.admin.query('UPDATE catalog_products SET fields = $2 WHERE id = $1', [
    shown.id,
    JSON.stringify({ rel: { t: 'product', id: draft.id }, rels: { t: 'list', items: [{ t: 'product', id: draft.id }, { t: 'product', id: shown.id }] } }),
  ]);
  await seedCollection(td, store.id, { handle: 'shelf', productIds: [shown.id, draft.id] });
  await seedCollection(td, store.id, { handle: 'hidden-shelf', status: 'draft', titleEn: SECRETS.hiddenCollection, titleAr: SECRETS.hiddenCollection, productIds: [draft.id] });
  const type = await seedContentType(td, store.id, 'branches');
  await seedEntry(td, store.id, type, { city: { t: 'text', ar: 'مدينة', en: 'City' }, item: { t: 'product', id: draft.id } });
  await seedEntry(td, store.id, type, { city: { t: 'text', ar: SECRETS.draftEntry, en: SECRETS.draftEntry } }, { status: 'draft' });
  await seedPage(td, store.id, { handle: 'about' });
  await td.admin.query("UPDATE content_pages SET title_en = $2, title_ar = $2, body_en = $2, body_ar = $2 WHERE handle = 'about' AND store_id = $1 AND false", [store.id, 'x']);
  await seedPage(td, store.id, { handle: 'secret-page', status: 'draft' });
  await td.admin.query("UPDATE content_pages SET title_en = $2, title_ar = $2, body_en = $2, body_ar = $2 WHERE handle = 'secret-page' AND store_id = $1", [store.id, SECRETS.draftPage]);

  // Shopper data: a message a visitor wrote, with the address they gave; the owner's own address.
  await td.admin.query(
    `INSERT INTO form_submissions (store_id, id, kind, name, email, phone, message, ip_hash) VALUES ($1, gen_random_uuid(), 'contact', 'Shopper', $2, '+96550000000', $3, $4)`,
    [store.id, SECRETS.shopperEmail, SECRETS.shopperMessage, 'a'.repeat(64)],
  );
  await td.admin.query(
    `INSERT INTO accounts (id, email, password_hash, created_at) VALUES (gen_random_uuid(), $1, $2, now())`,
    [SECRETS.ownerEmail, `$argon2id$v=19$m=16,t=2,p=1${'a'.repeat(22)}${'b'.repeat(43)}`],
  );

  // Another store, whose every word is a secret to this one.
  const other = await seedStore(td, 'other-objects');
  const theirs = await seedProduct(td, other.id, { handle: 'theirs', titleEn: SECRETS.otherStore, titleAr: SECRETS.otherStore, variants: [{ available: 7 }] });
  await seedCollection(td, other.id, { handle: 'shelf', titleEn: SECRETS.otherStore, titleAr: SECRETS.otherStore, productIds: [theirs.id] });
  await seedVersion(td, other.id, { final: 'published' });
}, 60_000);

afterAll(async () => {
  await h.close();
});

// ---------------------------------------------------------------------------
// The theme that prints every object, and every way to a product it can try.
// ---------------------------------------------------------------------------

/** One liquid snippet per object a theme can reach: the fields it prints as JSON. */
const PRINTS: Readonly<Record<(typeof THEME_OBJECTS)[number], string>> = {
  shop: '{{ shop | json }}',
  product: '{{ product | json }}{% for v in product.variants %}{{ v | json }}{% endfor %}{% for i in product.images %}{{ i | json }}{% endfor %}{{ product.fields.rel.title }}{% for r in product.fields.rels %}{{ r.title }}{% endfor %}',
  collection: '{{ collection | json }}{% paginate collection.products by 48 %}{% for p in collection.products %}{{ p | json }}{% endfor %}{% endpaginate %}',
  collections: '{% paginate collections by 48 %}{% for c in collections %}{{ c | json }}{% endfor %}{% endpaginate %}{{ collections.shelf | json }}{{ collections[\'hidden-shelf\'] | json }}{{ collections.shelf.products.size }}',
  cart: '{{ cart | json }}',
  page: '{{ page | json }}',
  content: '{% paginate content.branches by 48 %}{% for e in content.branches %}{{ e | json }}{{ e.item.title }}{% endfor %}{% endpaginate %}',
  search: '{{ search | json }}{% for r in search.results %}{{ r | json }}{% endfor %}',
  settings: '{{ settings | json }}',
  section: '{{ section | json }}',
  block: '{{ block | json }}',
  request: '{{ request | json }}',
  routes: '{{ routes | json }}',
  paginate: '{% paginate collections.all.products by 48 %}{{ paginate | json }}{% endpaginate %}',
  content_for_header: '',
  content_for_layout: '',
  template: '{{ template | json }}',
  form: '{{ form | json }}',
  forloop: '{% for p in collections.all.products %}{% if forloop.first %}{{ forloop | json }}{% endif %}{% endfor %}',
};

async function dumpTheme(): Promise<ThemeSource> {
  const files = await baseThemeFiles();
  const body = Object.values(PRINTS).join('\n');
  const section = `${body}\n{% schema %}{"name":"Dump","settings":[]}{% endschema %}`;
  const template = JSON.stringify({ sections: { main: { type: 'dump', settings: {} } }, order: ['main'] });
  const out: Record<string, string> = { ...files, 'sections/dump.liquid': section };
  for (const name of ['index', 'product', 'collection', 'cart', 'page', 'search', '404']) out[`templates/${name}.json`] = template;
  return out;
}

const ROUTES = [
  '/',
  '/products/shown',
  '/products/draft-one',
  '/products/archived-one',
  '/products/bare-one',
  '/collections/shelf',
  '/collections/all',
  '/collections/hidden-shelf',
  '/collections',
  '/pages/about',
  '/pages/secret-page',
  '/search?q=DRAFTTITLEZ',
  '/search?q=DRAFTSKUZ',
  '/search?q=ARCHIVEDTITLEZ',
  '/search?q=BARETITLEZ',
  '/search?q=OTHERSTOREZ',
  '/search?q=Shown',
  '/cart',
  '/nowhere',
];

describe('THM-8: what the theme prints, from every address', () => {
  it('prints every object a theme can reach (the list is the contract\'s, so a new object brings its own line here)', () => {
    expect(Object.keys(PRINTS).toSorted()).toEqual([...THEME_OBJECTS].toSorted());
  });

  it.each(['ar', 'en'] as const)('shows nothing of a draft, an archived or an empty product, a hidden collection or page, another store, a stock count or a shopper (%s)', async (language) => {
    await h.td.admin.query('UPDATE store_profile SET primary_locale = $2 WHERE store_id = $1', [store.id, language]);
    for (const path of ROUTES) {
      const res = await h.get(storeHost('objects-shop'), path);
      expect([200, 404], path).toContain(res.statusCode);
      for (const [name, secret] of Object.entries(SECRETS)) {
        expect(res.body, `${path} shows ${name}`).not.toContain(secret);
      }
    }
    await h.td.admin.query("UPDATE store_profile SET primary_locale = 'ar' WHERE store_id = $1", [store.id]);
  });

  it('answers a draft, an archived or an empty product, a hidden collection and a draft page as a page that is not there', async () => {
    for (const path of ['/products/draft-one', '/products/archived-one', '/products/bare-one', '/collections/hidden-shelf', '/pages/secret-page']) {
      const res = await h.get(storeHost('objects-shop'), path);
      expect(res.statusCode, path).toBe(404);
    }
  });

  it('still shows what is published, so the absence above means something', async () => {
    const res = await h.get(storeHost('objects-shop'), '/collections/shelf');
    expect(res.statusCode).toBe(200);
    expect(unescape(res.body)).toContain('"handle":"shown"');
    expect(unescape(res.body)).toContain('"available":true');
    // The collection holds a draft too: it counts and lists the one that is shown.
    expect(unescape(res.body)).toContain('"products_count":1');
  });
});

const unescape = (html: string): string => html.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/** The text a template printed for one object between two lines of marks, as parsed JSON objects found in it. */
function jsonObjects(html: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  // The output is HTML-escaped text; the JSON filter's own quotes survive as &quot; and are decoded here.
  const decoded = unescape(html);
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = 0; i < decoded.length; i += 1) {
    const c = decoded[i];
    if (inString) {
      if (c === '\\') i += 1;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"' && depth > 0) inString = true;
    else if (c === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (c === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        try {
          const value: unknown = JSON.parse(decoded.slice(start, i + 1));
          if (typeof value === 'object' && value !== null && !Array.isArray(value)) found.push(Object.fromEntries(Object.entries(value)));
        } catch {
          // Not JSON: a stray brace in the page.
        }
      }
    }
  }
  return found;
}

/** The first printed object that has every one of these keys. */
const withKeys = (objects: readonly Record<string, unknown>[], ...keys: string[]): Record<string, unknown> => {
  const one = objects.find((o) => keys.every((k) => Object.hasOwn(o, k)));
  if (one === undefined) throw new Error(`no printed object has ${keys.join(', ')}`);
  return one;
};

/** Every key of the object is one the contract names; an empty value may leave its key out. */
const onlyKeys = (object: Record<string, unknown>, allowed: readonly string[]): void => {
  expect(allowed).toEqual(expect.arrayContaining(Object.keys(object)));
};

describe('THM-8: each object has the fields of the contract and no others', () => {
  // docs/spec/theme-liquid.md, the table of objects: a field outside it is one the contract does not promise, and may be one it must not.
  const PRODUCT = ['available', 'compare_at_price', 'description', 'featured_image', 'fields', 'handle', 'id', 'images', 'options', 'price', 'price_max', 'price_min', 'selected_or_first_available_variant', 'suggested', 'title', 'url', 'variants'];
  // The first addition to contract 1 (spec 18.5, THM-27): what the catalog gives a product, a variant and a collection. No cost, no count.
  const PRODUCT_M22 = ['addon_groups', 'attribute', 'attributes', 'brand', 'has_addons', 'max_quantity', 'min_quantity', 'preorder', 'preorder_expected_on', 'quantity_step', 'sold_by_weight', 'tags', 'unit'];
  // Added by the reviews of م27 (spec 18.15): the average and count, the approved reviews, and their structured data.
  const PRODUCT_M27 = ['rating', 'rating_json_ld', 'reviews'];
  const VARIANT = ['available', 'barcode', 'compare_at_price', 'id', 'image', 'options', 'price', 'sku', 'title', 'weight'];
  const COLLECTION = ['children', 'description', 'fields', 'filters', 'handle', 'id', 'image', 'parent', 'products', 'products_count', 'suggested', 'title', 'url'];
  const SHOP = ['currency', 'description', 'email', 'locale', 'locales', 'logo', 'name', 'phone', 'taxes_included', 'whatsapp', 'whatsapp_digits'];
  const IMAGE = ['alt', 'height', 'src', 'width'];

  it('a product, its variants and its pictures', async () => {
    const objects = jsonObjects((await h.get(storeHost('objects-shop'), '/products/shown')).body);
    onlyKeys(withKeys(objects, 'selected_or_first_available_variant'), [...PRODUCT, ...PRODUCT_M22, ...PRODUCT_M27]);
    onlyKeys(withKeys(objects, 'src'), IMAGE);
    // The three variants say whether they can be bought, and nothing more: no 31337, no 4242, no 0 as a count.
    const variants = objects.filter((o) => Object.hasOwn(o, 'options') && Object.hasOwn(o, 'price') && !Object.hasOwn(o, 'handle'));
    expect(variants.map((v) => v['available'])).toEqual([true, false, true]);
    for (const variant of variants) {
      onlyKeys(variant, VARIANT);
      expect(typeof variant['available']).toBe('boolean');
    }
  });

  it('a collection, the shop, the cart, the request, the routes and the template', async () => {
    const objects = jsonObjects((await h.get(storeHost('objects-shop'), '/collections/shelf')).body);
    onlyKeys(withKeys(objects, 'products_count'), COLLECTION);
    onlyKeys(withKeys(objects, 'name', 'currency', 'locales'), SHOP);
    expect(Object.keys(withKeys(objects, 'item_count')).toSorted()).toEqual(['currency', 'item_count', 'items', 'notices', 'taxes_included', 'total_price']);
    expect(Object.keys(withKeys(objects, 'page_type')).toSorted()).toEqual(['host', 'locale', 'page_type', 'path']);
    expect(Object.keys(withKeys(objects, 'root_url')).toSorted()).toEqual(['all_products_collection_url', 'cart_url', 'collections_url', 'root_url', 'search_url']);
    // The renderer is not told the host it was reached on.
    expect(withKeys(objects, 'page_type')['host']).toBe('');
  });

  it('a page', async () => {
    const objects = jsonObjects((await h.get(storeHost('objects-shop'), '/pages/about')).body);
    onlyKeys(withKeys(objects, 'handle', 'title', 'url', 'content', 'paragraphs'), ['content', 'handle', 'paragraphs', 'suggested', 'title', 'url']);
  });
});

// ---------------------------------------------------------------------------
// The data source, asked directly.
// ---------------------------------------------------------------------------

describe('THM-8: what the data source hands the renderer', () => {
  it('holds no draft, no stock count and nothing of a shopper, in any of its answers, in either language', async () => {
    for (const locale of ['ar', 'en'] as const) {
      const opened = await openPostgresStorefrontWith({ database: h.td.name }, store.id, locale);
      try {
        const page = { page: 1, pageSize: 48 };
        const answers = [
          await opened.data.shop(),
          await opened.data.product('shown'),
          await opened.data.product('draft-one'),
          await opened.data.product('archived-one'),
          await opened.data.product('bare-one'),
          await opened.data.collection('shelf'),
          await opened.data.collection('hidden-shelf'),
          await opened.data.collections(page),
          await opened.data.collectionProducts('shelf', page),
          await opened.data.collectionProducts('hidden-shelf', page),
          await opened.data.allProducts(page),
          await opened.data.contentEntries('branches', page),
          await opened.data.page('about'),
          await opened.data.page('secret-page'),
          await opened.data.search(SECRETS.draftTitle, page),
          await opened.data.search(SECRETS.draftSku, page),
          await opened.data.search('SKU-SHOWN', page),
          await opened.data.search('Shown', page),
        ];
        const text = JSON.stringify(answers);
        for (const [name, secret] of Object.entries(SECRETS)) expect(text, `${locale}: ${name}`).not.toContain(secret);
        expect(text).not.toContain(draftId);
        // What it says of a variant is that it can be bought or can not.
        const product = await opened.data.product('shown');
        expect(product?.variants.map((v) => v.available)).toEqual([true, false, true]);
        for (const variant of product?.variants ?? []) expect(Object.keys(variant).toSorted()).toEqual(['available', 'barcode', 'compareAtPrice', 'id', 'image', 'options', 'price', 'sku', 'title', 'weightGrams']);
        expect(Object.keys(product ?? {}).toSorted()).toEqual(['addonGroups', 'attributes', 'available', 'brand', 'buyMin', 'buyStep', 'description', 'fields', 'handle', 'id', 'images', 'options', 'preorder', 'priceMax', 'priceMin', 'soldByWeight', 'suggested', 'tags', 'title', 'unit', 'variants']);
        // A store address's data is never a suggestion (spec 11.4.1): the flag exists, and it is false.
        expect(product?.suggested).toBe(false);
        expect(await opened.data.product('draft-one')).toBeUndefined();
        expect(await opened.data.collection('hidden-shelf')).toBeUndefined();
        expect(await opened.data.page('secret-page')).toBeUndefined();
        // A reference to a draft reads as nothing.
        expect(product?.fields['rel']).toBeUndefined();
        expect(product?.fields['rels']).toEqual([{ kind: 'product', handle: 'shown' }]);
        const entries = await opened.data.contentEntries('branches', page);
        expect(entries.total).toBe(1);
        expect(entries.items[0]?.fields['item']).toBeUndefined();
      } finally {
        await opened.close();
      }
    }
  });
});

// ---------------------------------------------------------------------------
// The render role.
// ---------------------------------------------------------------------------

const render = () => h.td.rawPool('arabfy_render');

describe('THM-8: the role the renderer connects as', () => {

  it('can not read the tables a draft, a stock count, a shopper or an order live in', async () => {
    const tables = await h.td.admin.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
        AND (relname ~ 'catalog_|inventory|order|customer|shopper|checkout|form_|accounts|sessions|audit|outbox')`,
    );
    expect(tables.rows.map((r) => r.relname)).toEqual(expect.arrayContaining(['catalog_products', 'catalog_variants', 'inventory_levels', 'form_submissions', 'accounts']));
    for (const { relname } of tables.rows) {
      await expect(render().query(`SELECT 1 FROM ${relname} LIMIT 1`), relname).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('can not call the stock functions or any function of the application that moves or reads stock', async () => {
    await expect(render().query(`SELECT * FROM stock_store()`)).rejects.toMatchObject({ code: '42501' });
    await expect(render().query(`SELECT stock_untrack('${draftId}', 'a', 'b', now())`)).rejects.toMatchObject({ code: '42501' });
  });

  it('has views with no column for a stock, a status, a cost, an order, a shopper or an address of a visitor', async () => {
    const r = await h.td.admin.query<{ relname: string; attname: string }>(
      `SELECT c.relname, a.attname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v' AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname ~ '(^|_)(available|quantity|stock|inventory|status|cost|order|orders|customer|shopper|buyer|ip|password|token|secret|owner|account|submission)($|_)'
               OR a.attname = 'published')
          AND a.attname <> 'in_stock'`,
    );
    expect(r.rows).toEqual([]);
  });

  it('shows through its views one store and no other, and the published ones of that store', async () => {
    const client = await render().connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [store.id]);
      const products = await client.query<{ handle: string }>('SELECT handle FROM pub_catalog_products ORDER BY 1');
      expect(products.rows.map((p) => p.handle)).toEqual(['shown']);
      const redirects = await client.query('SELECT 1 FROM pub_catalog_product_redirects');
      expect(redirects.rowCount).toBe(0);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });

  it('can read an old handle only of a product that is published, never of a draft', async () => {
    await h.td.admin.query("UPDATE catalog_products SET handle = 'draft-two' WHERE id = $1", [draftId]);
    const client = await render().connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [store.id]);
      expect((await client.query('SELECT 1 FROM pub_catalog_product_redirects')).rowCount).toBe(0);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    await h.td.admin.query("UPDATE catalog_products SET handle = 'draft-one' WHERE id = $1", [draftId]);
  });
});
