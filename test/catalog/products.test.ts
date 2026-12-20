// CAT-1: a product with two sizes and two colours makes four variants, and it
// shows in the shop. Plus what makes the write side safe: draft to published,
// a price that is an integer in minor units, one SKU once per store, the
// events, and the isolation of two stores.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createCatalogRig, makeShop, productWithVariants, actorWith, viewRows, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

const SIZES = { nameEn: 'Size', nameAr: 'المقاس', valuesEn: ['S', 'M'], valuesAr: ['صغير', 'وسط'] };
const COLOURS = { nameEn: 'Colour', nameAr: 'اللون', valuesEn: ['Red', 'Blue'], valuesAr: ['أحمر', 'أزرق'] };

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'no error';
}

describe('CAT-1: options make variants', () => {
  it('two sizes and two colours make four variants, and the published product shows in the storefront view', async () => {
    const product = await productWithVariants(rig, shop, [SIZES, COLOURS], 'shirt-cat1');
    expect(product.variants).toHaveLength(4);
    expect(product.variants.map((v) => v.optionValuesEn)).toEqual([
      ['S', 'Red'],
      ['S', 'Blue'],
      ['M', 'Red'],
      ['M', 'Blue'],
    ]);
    expect(product.variants[0]).toMatchObject({ priceMinor: '14999', titleEn: 'S / Red', titleAr: 'صغير / أحمر' });
    expect(product.options.map((o) => o.nameEn)).toEqual(['Size', 'Colour']);

    // A draft is not in the shop; published it is, with its four variants.
    const inShop = () => viewRows(rig, shop.storeId, 'SELECT 1 FROM pub_catalog_products WHERE handle = $1', ['shirt-cat1']);
    expect(await inShop()).toHaveLength(0);
    await rig.catalog.publishProduct(shop.owner, product.id);
    expect(await inShop()).toHaveLength(1);
    const variants = await viewRows(rig, shop.storeId, 'SELECT price_amount, in_stock FROM pub_catalog_variants WHERE product_id = $1', [product.id]);
    expect(variants).toHaveLength(4);
    expect(variants[0]).toMatchObject({ price_amount: '14999', in_stock: true });
  });

  it('the product option names the storefront reads follow the options', async () => {
    const product = await productWithVariants(rig, shop, [SIZES, COLOURS], 'shirt-names');
    const row = await rig.stores.td.admin.query<{ option_names_en: string[]; option_names_ar: string[] }>('SELECT option_names_en, option_names_ar FROM catalog_products WHERE id = $1', [product.id]);
    expect(row.rows[0]).toEqual({ option_names_en: ['Size', 'Colour'], option_names_ar: ['المقاس', 'اللون'] });
  });

  it('generating again keeps a variant that is still wanted, with its own price, and drops the one that is not', async () => {
    const product = await productWithVariants(rig, shop, [SIZES], 'shirt-regen');
    const small = product.variants[0];
    if (small === undefined) throw new Error('no variant');
    await rig.catalog.updateVariant(shop.owner, product.id, small.id, { priceMinor: '2000', sku: 'REGEN-S' });
    await rig.catalog.setOptions(shop.owner, product.id, [{ nameAr: 'المقاس', nameEn: 'Size', valuesAr: ['صغير', 'كبير'], valuesEn: ['S', 'L'] }]);
    const again = await rig.catalog.generateVariants(shop.owner, product.id, { priceMinor: '3000' });
    expect(again.variants.map((v) => [v.optionValuesEn[0], v.priceMinor])).toEqual([['S', '2000'], ['L', '3000']]);
    expect(again.variants[0]?.id).toBe(small.id);
  });
});

describe('the product', () => {
  it('is born a draft, with a handle that is unique in the store', async () => {
    const first = await rig.catalog.createProduct(shop.owner, { titleAr: 'كوب', titleEn: 'Mug', handle: 'mug-unique' });
    expect(first).toMatchObject({ status: 'draft', handle: 'mug-unique', version: 1 });
    expect(await codeOf(rig.catalog.createProduct(shop.owner, { titleEn: 'Mug 2', handle: 'mug-unique' }))).toBe('catalog.handle_taken');
  });

  it('makes a handle from the English title when none is given, and from nothing readable otherwise', async () => {
    const a = await rig.catalog.createProduct(shop.owner, { titleEn: 'Blue Mug!' });
    expect(a.handle).toBe('blue-mug');
    const b = await rig.catalog.createProduct(shop.owner, { titleAr: 'كوب أزرق' });
    expect(b.handle).toMatch(/^p-[0-9a-f]{8}$/u);
  });

  it('needs a title in one language at least, and a handle that is a clean url segment', async () => {
    expect(await codeOf(rig.catalog.createProduct(shop.owner, { titleAr: '  ', titleEn: '' }))).toBe('catalog.title_required');
    expect(await codeOf(rig.catalog.createProduct(shop.owner, { titleEn: 'x', handle: 'a b' }))).toBe('catalog.handle_invalid');
    expect(await codeOf(rig.catalog.createProduct(shop.owner, { titleEn: 'x', handle: 'a/b' }))).toBe('catalog.handle_invalid');
  });

  it('cannot be published without a variant, and publishing and archiving move its status', async () => {
    const empty = await rig.catalog.createProduct(shop.owner, { titleEn: 'Empty' });
    expect(await codeOf(rig.catalog.publishProduct(shop.owner, empty.id))).toBe('catalog.product_needs_variant');
    const product = await productWithVariants(rig, shop, [SIZES], 'status-flow');
    expect((await rig.catalog.publishProduct(shop.owner, product.id)).status).toBe('active');
    expect((await rig.catalog.archiveProduct(shop.owner, product.id)).status).toBe('archived');
    expect(await viewRows(rig, shop.storeId, 'SELECT 1 FROM pub_catalog_products WHERE id = $1', [product.id])).toHaveLength(0);
  });

  it('updates its texts, and every change raises the version by one', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Old', handle: 'versioned' });
    const updated = await rig.catalog.updateProduct(shop.owner, product.id, { titleEn: 'New', seoTitleEn: 'Seo' });
    expect(updated).toMatchObject({ titleEn: 'New', seoTitleEn: 'Seo', version: 2 });
  });
});

describe('variants', () => {
  it('keep a price as an integer in minor units and refuse anything else', async () => {
    const product = await productWithVariants(rig, shop, [SIZES], 'price-rules');
    const variant = product.variants[0];
    if (variant === undefined) throw new Error('no variant');
    expect(await codeOf(rig.catalog.updateVariant(shop.owner, product.id, variant.id, { priceMinor: '149.99' }))).toBe('catalog.price_invalid');
    expect(await codeOf(rig.catalog.updateVariant(shop.owner, product.id, variant.id, { priceMinor: '-1' }))).toBe('catalog.price_invalid');
    expect(await codeOf(rig.catalog.updateVariant(shop.owner, product.id, variant.id, { priceMinor: '9223372036854775808' }))).toBe('catalog.price_invalid');
    const ok = await rig.catalog.updateVariant(shop.owner, product.id, variant.id, { priceMinor: '14999', compareAtMinor: '19999' });
    expect(ok.variants[0]).toMatchObject({ priceMinor: '14999', compareAtMinor: '19999' });
  });

  it('have an SKU that is unique in the store, however it is written', async () => {
    const a = await productWithVariants(rig, shop, [SIZES], 'sku-a');
    const b = await productWithVariants(rig, shop, [SIZES], 'sku-b');
    const [first, second] = [a.variants[0], b.variants[0]];
    if (first === undefined || second === undefined) throw new Error('no variant');
    await rig.catalog.updateVariant(shop.owner, a.id, first.id, { sku: 'SKU-1' });
    expect(await codeOf(rig.catalog.updateVariant(shop.owner, b.id, second.id, { sku: 'sku-1' }))).toBe('catalog.sku_taken');
    // The same SKU in another store is another thing.
    const other = await makeShop(rig);
    const mine = await productWithVariants(rig, other, [SIZES], 'sku-other');
    const variant = mine.variants[0];
    if (variant === undefined) throw new Error('no variant');
    expect((await rig.catalog.updateVariant(other.owner, mine.id, variant.id, { sku: 'SKU-1' })).variants[0]?.sku).toBe('SKU-1');
  });
});

describe('collections', () => {
  it('are made by hand, a product may be in several, and the storefront reads them', async () => {
    const product = await productWithVariants(rig, shop, [SIZES], 'in-collections');
    await rig.catalog.publishProduct(shop.owner, product.id);
    const summer = await rig.catalog.createCollection(shop.owner, { titleEn: 'Summer', titleAr: 'صيف', handle: 'summer' });
    const sale = await rig.catalog.createCollection(shop.owner, { titleEn: 'Sale', handle: 'sale' });
    await rig.catalog.setCollectionProducts(shop.owner, summer.id, [product.id]);
    await rig.catalog.setCollectionProducts(shop.owner, sale.id, [product.id]);
    await rig.catalog.updateCollection(shop.owner, summer.id, { status: 'active' });
    const seen = await viewRows(rig, shop.storeId, 'SELECT collection_handle FROM pub_catalog_collection_products WHERE product_id = $1', [product.id]);
    expect(seen).toEqual([{ collection_handle: 'summer' }]);
    expect(await codeOf(rig.catalog.createCollection(shop.owner, { titleEn: 'Again', handle: 'summer' }))).toBe('catalog.handle_taken');
    expect((await rig.catalog.listCollections(shop.owner)).map((c) => c.handle)).toEqual(expect.arrayContaining(['summer', 'sale']));
  });

  it('refuse a product of another store', async () => {
    const other = await makeShop(rig);
    const foreign = await rig.catalog.createProduct(other.owner, { titleEn: 'Foreign' });
    const collection = await rig.catalog.createCollection(shop.owner, { titleEn: 'Mine', handle: 'mine-only' });
    expect(await codeOf(rig.catalog.setCollectionProducts(shop.owner, collection.id, [foreign.id]))).toBe('catalog.product_not_found');
  });
});

describe('the events', () => {
  it('product.changed is written when a product is created, published and archived, and carries the version', async () => {
    const product = await productWithVariants(rig, shop, [SIZES], 'evented');
    await rig.catalog.publishProduct(shop.owner, product.id);
    await rig.catalog.archiveProduct(shop.owner, product.id);
    const events = await rig.stores.td.admin.query<{ entity_version: number; payload: { change: string; status: string } }>(
      `SELECT entity_version, payload FROM outbox_events WHERE store_id = $1 AND type = 'product.changed' AND entity_id = $2 ORDER BY entity_version`,
      [shop.storeId, product.id],
    );
    const last = events.rows.at(-1);
    expect(last?.payload).toMatchObject({ change: 'updated', status: 'archived' });
    expect(events.rows.map((e) => e.payload.status)).toContain('active');
    const versions = events.rows.map((e) => e.entity_version);
    expect(versions).toEqual([...versions].toSorted((a, b) => a - b));
    expect(new Set(versions).size).toBe(versions.length);
  });
});

describe('who may', () => {
  it('a reader reads and cannot write; a stranger store is not found; nobody at all is unauthenticated', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Guarded', handle: 'guarded' });
    const reader = actorWith(shop, ['read_products']);
    expect((await rig.catalog.getProduct(reader, product.id)).handle).toBe('guarded');
    expect(await codeOf(rig.catalog.updateProduct(reader, product.id, { titleEn: 'x' }))).toBe('actor.scope_missing');
    expect(await codeOf(rig.catalog.getProduct(actorWith(shop, []), product.id))).toBe('actor.scope_missing');
    const other = await makeShop(rig);
    expect(await codeOf(rig.catalog.getProduct(other.owner, product.id))).toBe('catalog.product_not_found');
    expect(await codeOf(rig.catalog.getProduct(undefined, product.id))).toBe('actor.missing');
  });

  it('one store never sees another\'s products in a list or by a guessed id', async () => {
    const other = await makeShop(rig);
    await rig.catalog.createProduct(other.owner, { titleEn: 'Theirs', handle: 'theirs' });
    const mine = (await rig.catalog.listProducts(shop.owner, {})).items;
    expect(mine.map((p) => p.handle)).not.toContain('theirs');
    const theirs = (await rig.catalog.listProducts(other.owner, {})).items;
    expect(theirs.map((p) => p.handle)).toEqual(['theirs']);
  });
});
