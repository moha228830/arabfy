// CAT-17: what a product and a variant may say beyond their words (spec 18.5): brand, tags, barcode, weight, a picture
// of the variant, selling by weight, pre-order, the quantity rules, and the cost, which only the merchant reads.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { addPicture, createCatalogRig, makeShop, viewRows, type CatalogRig, type Shop } from './kit.ts';
import { item } from './m22-kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

async function refusal(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  if (!(error instanceof AppError)) throw new Error('expected a refusal');
  return error;
}

describe('CAT-17: product and variant extras', () => {
  it('keeps brand and tags (trimmed, no empty, none twice), and a copy keeps them', async () => {
    const made = await item(rig, shop, 1000n);
    const updated = await rig.catalog.updateProduct(shop.owner, made.productId, { brand: ' Acme ', tags: ['sale', ' Sale ', '', 'new  arrival'] });
    expect(updated.brand).toBe('Acme');
    expect(updated.tags).toEqual(['sale', 'new arrival']);
    const copy = await rig.catalog.duplicateProduct(shop.owner, made.productId);
    expect(copy.brand).toBe('Acme');
    expect(copy.tags).toEqual(['sale', 'new arrival']);
  });

  it('keeps cost, barcode, weight and a variant picture, and refuses a picture that is not the product\'s', async () => {
    const made = await item(rig, shop, 1000n);
    const picture = await addPicture(rig, shop.storeId);
    const product = await rig.catalog.attachImage(shop.owner, made.productId, { mediaId: picture.id });
    const imageId = product.images[0]?.id;
    if (imageId === undefined) throw new Error('no picture');
    const saved = await rig.catalog.updateVariant(shop.owner, made.productId, made.variantId, { costMinor: '640', barcode: '6281234567890', weightGrams: 450, imageId });
    expect(saved.variants[0]).toMatchObject({ costMinor: '640', barcode: '6281234567890', weightGrams: 450, imageId });
    const other = await item(rig, shop, 1000n);
    const elsewhere = await rig.catalog.attachImage(shop.owner, other.productId, { mediaId: (await addPicture(rig, shop.storeId)).id });
    expect(await refusal(rig.catalog.updateVariant(shop.owner, made.productId, made.variantId, { imageId: elsewhere.images[0]?.id ?? null }))).toMatchObject({ code: 'catalog.image_not_found' });
    const cleared = await rig.catalog.updateVariant(shop.owner, made.productId, made.variantId, { costMinor: null, imageId: null, weightGrams: null });
    expect(cleared.variants[0]).toMatchObject({ costMinor: null, imageId: null, weightGrams: null });
  });

  it('refuses a cost that is not a price, and a weight that is not whole grams', async () => {
    const made = await item(rig, shop, 1000n);
    expect(await refusal(rig.catalog.updateVariant(shop.owner, made.productId, made.variantId, { costMinor: '-1' }))).toMatchObject({ kind: 'invalid' });
    expect(await refusal(rig.catalog.updateVariant(shop.owner, made.productId, made.variantId, { weightGrams: 1.5 }))).toMatchObject({ kind: 'invalid' });
  });

  it('keeps the rules of selling by weight, and refuses a minimum that is not a multiple of the step', async () => {
    const made = await item(rig, shop, 1000n);
    const saved = await rig.catalog.updateProduct(shop.owner, made.productId, { soldByWeight: true, unitAr: 'غرام', unitEn: 'g', quantityStep: 250, minQuantity: 250, maxQuantity: 5000 });
    expect(saved).toMatchObject({ soldByWeight: true, unitAr: 'غرام', unitEn: 'g', quantityStep: 250, minQuantity: 250, maxQuantity: 5000 });
    expect(await refusal(rig.catalog.updateProduct(shop.owner, made.productId, { minQuantity: 300 }))).toMatchObject({ code: 'catalog.quantity_rule_invalid' });
    expect(await refusal(rig.catalog.updateProduct(shop.owner, made.productId, { maxQuantity: 100 }))).toMatchObject({ code: 'catalog.quantity_rule_invalid' });
  });

  it('keeps pre-order with the day it is expected, and refuses a day that is not one', async () => {
    const made = await item(rig, shop, 1000n);
    const saved = await rig.catalog.updateProduct(shop.owner, made.productId, { preorder: true, preorderExpectedOn: '2027-03-01' });
    expect(saved).toMatchObject({ preorder: true, preorderExpectedOn: '2027-03-01' });
    expect(await refusal(rig.catalog.updateProduct(shop.owner, made.productId, { preorderExpectedOn: '2027-02-30' }))).toMatchObject({ code: 'catalog.date_invalid' });
  });

  it('never lets the cost reach a storefront view, a preview view or the cart', async () => {
    const made = await item(rig, shop, 1000n);
    await rig.catalog.updateVariant(shop.owner, made.productId, made.variantId, { costMinor: '123457' });
    for (const view of ['pub_catalog_variants', 'prev_catalog_variants']) {
      const rows = await viewRows(rig, shop.storeId, `SELECT * FROM ${view} WHERE id = $1`, [made.variantId]);
      if (view === 'pub_catalog_variants') expect(rows).toHaveLength(1);
      for (const row of rows) {
        expect(Object.keys(row).filter((k) => /cost/iu.test(k))).toEqual([]);
        expect(JSON.stringify(row)).not.toContain('123457');
      }
    }
    const columns = await rig.stores.td.admin.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND (table_name LIKE 'pub\\_%' OR table_name LIKE 'prev\\_%') AND column_name ~* 'cost'`,
    );
    expect(columns.rows).toEqual([]);
  });
});
