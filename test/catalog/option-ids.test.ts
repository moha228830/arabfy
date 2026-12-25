// CAT-8: every option value has an id of its own, and a variant is the combination of those ids. Renaming a
// value changes what the shopper reads and nothing the merchant keeps: the variant, its price, SKU and stock.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OptionDef } from '../../src/modules/catalog/index.ts';
import { createCatalogRig, makeShop, productWithVariants, type CatalogRig, type Shop } from './kit.ts';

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
const COLOR = { nameEn: 'Color', valuesEn: ['Red', 'Blue'], valuesAr: ['أحمر', 'أزرق'] };

function withNames(options: readonly OptionDef[], names: readonly (readonly [string, string])[]): OptionDef[] {
  return options.map((o, i) => ({ ...o, valuesEn: o.valuesEn.map((v) => (v === names[i]?.[0] ? names[i][1] : v)) }));
}

describe('CAT-8: option value ids', () => {
  it('gives every value an id that stays when the product is read again', async () => {
    const product = await productWithVariants(rig, shop, [SIZE, COLOR]);
    const ids = product.options.flatMap((o) => o.valueIds ?? []);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    const again = await rig.catalog.getProduct(shop.owner, product.id);
    expect(again.options.flatMap((o) => o.valueIds ?? [])).toEqual(ids);
    expect(product.variants.every((v) => v.optionValueIds.length === 2)).toBe(true);
  });

  it('keeps the variant, its price, SKU and stock when a value is renamed', async () => {
    const product = await productWithVariants(rig, shop, [SIZE, COLOR]);
    const target = product.variants.find((v) => v.optionValuesEn.join() === 'S,Red');
    if (target === undefined) throw new Error('no S/Red');
    await rig.catalog.updateVariant(shop.owner, product.id, target.id, { priceMinor: '2500', sku: 'SHIRT-S-RED' });
    await rig.catalog.setStock(shop.owner, { variantId: target.id, available: 7 });

    const renamed = await rig.catalog.setOptions(shop.owner, product.id, withNames(product.options, [['S', 'Small']]));
    const after = await rig.catalog.generateVariants(shop.owner, product.id, { priceMinor: '999' });

    expect(after.variants.map((v) => v.id).toSorted()).toEqual(product.variants.map((v) => v.id).toSorted());
    const kept = after.variants.find((v) => v.id === target.id);
    expect(kept).toMatchObject({ priceMinor: '2500', sku: 'SHIRT-S-RED', stock: 7, optionValuesEn: ['Small', 'Red'], titleEn: 'Small / Red' });
    expect(renamed.options[0]?.valueIds).toEqual(product.options[0]?.valueIds);
  });

  it('adds only the variants of a new value and keeps every other one', async () => {
    const product = await productWithVariants(rig, shop, [SIZE]);
    const options: OptionDef[] = [{ nameAr: 'Size', nameEn: 'Size', valuesAr: ['صغير', 'وسط', 'كبير'], valuesEn: ['S', 'M', 'L'], valueIds: [...(product.options[0]?.valueIds ?? []), null] }];
    await rig.catalog.setOptions(shop.owner, product.id, options);
    const after = await rig.catalog.generateVariants(shop.owner, product.id, { priceMinor: '5' });
    expect(after.variants).toHaveLength(3);
    for (const old of product.variants) expect(after.variants.find((v) => v.id === old.id)?.priceMinor).toBe(old.priceMinor);
  });

  it('refuses an id that belongs to no value of the product, or is repeated', async () => {
    const product = await productWithVariants(rig, shop, [SIZE]);
    const ids = product.options[0]?.valueIds ?? [];
    const bad = (valueIds: (string | null)[]): OptionDef[] => [{ ...SIZE, nameAr: 'Size', valueIds }];
    await expect(rig.catalog.setOptions(shop.owner, product.id, bad([ids[0] ?? '', ids[0] ?? '']))).rejects.toMatchObject({ code: 'catalog.option_invalid' });
    await expect(rig.catalog.setOptions(shop.owner, product.id, bad([randomUUID(), null]))).rejects.toMatchObject({ code: 'catalog.option_invalid' });
  });

  it('moves the variants a store already has onto ids without losing one', async () => {
    const product = await productWithVariants(rig, shop, [SIZE, COLOR]);
    const admin = rig.stores.td.admin;
    // The state before the migration: no value rows, variants known by their names alone.
    await admin.query('DELETE FROM catalog_option_values WHERE product_id = $1', [product.id]);
    await admin.query("UPDATE catalog_variants SET option_value_ids = '{}' WHERE product_id = $1", [product.id]);

    await admin.query(await readFile(new URL('../../db/migrations/0050_option_value_backfill.sql', import.meta.url), 'utf8'));

    const values = await admin.query('SELECT 1 FROM catalog_option_values WHERE product_id = $1', [product.id]);
    expect(values.rowCount).toBe(4);
    const moved = await rig.catalog.getProduct(shop.owner, product.id);
    expect(moved.variants.map((v) => v.id).toSorted()).toEqual(product.variants.map((v) => v.id).toSorted());
    for (const v of moved.variants) {
      const ids = (moved.options.flatMap((o) => o.valueIds ?? []));
      expect(v.optionValueIds).toHaveLength(2);
      expect(v.optionValueIds.every((id) => ids.includes(id))).toBe(true);
    }
    expect(new Set(moved.variants.map((v) => v.optionValueIds.join())).size).toBe(4);
  });
});
