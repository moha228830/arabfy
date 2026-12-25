// CAT-11: deleting a product that no order names removes it; one an order names is archived and kept. Copying a
// product makes an unpublished draft with its own handle and title and no stock.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCatalogRig, makeShop, orderFor, productWithVariants, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

const SIZE = { nameEn: 'Size', valuesEn: ['S', 'M'], valuesAr: ['صغير', 'وسط'] };

async function countOf(table: string, productId: string): Promise<number> {
  return (await rig.stores.td.admin.query(`SELECT 1 FROM ${table} WHERE product_id = $1`, [productId])).rowCount ?? 0;
}

describe('CAT-11: delete', () => {
  it('deletes a product with no orders, with its variants, options and stock', async () => {
    const product = await productWithVariants(rig, shop, [SIZE]);
    const variant = product.variants[0];
    if (variant === undefined) throw new Error('no variant');
    await rig.catalog.setStock(shop.owner, { variantId: variant.id, available: 3 });

    const result = await rig.catalog.deleteProduct(shop.owner, product.id);

    expect(result).toEqual({ outcome: 'deleted' });
    expect((await rig.stores.td.admin.query('SELECT 1 FROM catalog_products WHERE id = $1', [product.id])).rowCount).toBe(0);
    expect(await countOf('catalog_variants', product.id)).toBe(0);
    expect(await countOf('catalog_option_values', product.id)).toBe(0);
    expect((await rig.stores.td.admin.query('SELECT 1 FROM inventory_levels WHERE variant_id = $1', [variant.id])).rowCount).toBe(0);
    await expect(rig.catalog.getProduct(shop.owner, product.id)).rejects.toMatchObject({ code: 'catalog.product_not_found' });
  });

  it('archives a product an order names, and keeps everything the order points at', async () => {
    const product = await productWithVariants(rig, shop, [SIZE]);
    const variant = product.variants[0];
    if (variant === undefined) throw new Error('no variant');
    await rig.catalog.publishProduct(shop.owner, product.id);
    await orderFor(rig, shop, product.id, variant.id);

    const result = await rig.catalog.deleteProduct(shop.owner, product.id);

    expect(result).toEqual({ outcome: 'archived' });
    expect((await rig.catalog.getProduct(shop.owner, product.id)).status).toBe('archived');
    expect(await countOf('catalog_variants', product.id)).toBe(2);
  });

  it('does not touch a product of another store', async () => {
    const other = await makeShop(rig);
    const theirs = await productWithVariants(rig, other, [SIZE]);
    await expect(rig.catalog.deleteProduct(shop.owner, theirs.id)).rejects.toMatchObject({ code: 'catalog.product_not_found' });
    expect((await rig.stores.td.admin.query("SELECT 1 FROM catalog_products WHERE id = $1", [theirs.id])).rowCount).toBe(1);
  });
});

describe('CAT-11: copy', () => {
  it('makes an unpublished draft with a new handle and a marked title, and no stock', async () => {
    const product = await productWithVariants(rig, shop, [SIZE], 'linen-shirt');
    const first = product.variants[0];
    if (first === undefined) throw new Error('no variant');
    await rig.catalog.updateVariant(shop.owner, product.id, first.id, { priceMinor: '2500', sku: 'LINEN-S' });
    await rig.catalog.setStock(shop.owner, { variantId: first.id, available: 9 });
    await rig.catalog.publishProduct(shop.owner, product.id);

    const copy = await rig.catalog.duplicateProduct(shop.owner, product.id);

    expect(copy.id).not.toBe(product.id);
    expect(copy.status).toBe('draft');
    expect(copy.handle).not.toBe('linen-shirt');
    expect(copy.handle).toMatch(/^linen-shirt/u);
    expect(copy.titleEn).toBe('Shirt (copy)');
    expect(copy.titleAr).toBe('قميص (نسخة)');
    expect(copy.options.map((o) => o.valuesEn)).toEqual([['S', 'M']]);
    expect(copy.options[0]?.valueIds).not.toEqual(product.options[0]?.valueIds);
    expect(copy.variants.map((v) => v.optionValuesEn)).toEqual([['S'], ['M']]);
    expect(copy.variants[0]).toMatchObject({ priceMinor: '2500', stock: null });
    expect(copy.variants[0]?.sku).toBeNull();
    const levels = await rig.stores.td.admin.query('SELECT 1 FROM inventory_levels WHERE variant_id = ANY($1::uuid[])', [copy.variants.map((v) => v.id)]);
    expect(levels.rowCount).toBe(0);
    expect((await rig.catalog.getProduct(shop.owner, product.id)).status).toBe('active');
  });

  it('copies a copy under yet another handle', async () => {
    const product = await productWithVariants(rig, shop, [SIZE], 'wool-hat');
    const one = await rig.catalog.duplicateProduct(shop.owner, product.id);
    const two = await rig.catalog.duplicateProduct(shop.owner, product.id);
    expect(new Set([product.handle, one.handle, two.handle]).size).toBe(3);
  });
});
