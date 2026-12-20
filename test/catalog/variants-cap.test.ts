// CAT-5: a combination of options that makes 125 variants is refused, with the
// number in the answer, and nothing is created. 100 is allowed, three options
// is the most, and the database holds the same line for a writer that skips
// the use case.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

const values = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
const option = (name: string, count: number) => ({ nameAr: name, nameEn: name, valuesAr: values('ع', count), valuesEn: values(name, count) });

async function variantCount(productId: string): Promise<number> {
  const r = await rig.stores.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM catalog_variants WHERE product_id = $1', [productId]);
  return Number(r.rows[0]?.n);
}

describe('CAT-5: the cap of 100 variants', () => {
  it('refuses 5 x 5 x 5 = 125, says the number, and creates nothing', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Too many' });
    const error = await rig.catalog.setOptions(shop.owner, product.id, [option('A', 5), option('B', 5), option('C', 5)]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ kind: 'invalid', code: 'catalog.variant_cap', details: { count: 125, max: 100 } });
    expect(await variantCount(product.id)).toBe(0);
    expect((await rig.catalog.getProduct(shop.owner, product.id)).options).toEqual([]);
    const names = await rig.stores.td.admin.query<{ option_names_en: string[] }>('SELECT option_names_en FROM catalog_products WHERE id = $1', [product.id]);
    expect(names.rows[0]?.option_names_en).toEqual([]);
  });

  it('allows 4 x 5 x 5 = 100 exactly, and makes all 100', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Exactly 100' });
    await rig.catalog.setOptions(shop.owner, product.id, [option('A', 4), option('B', 5), option('C', 5)]);
    const made = await rig.catalog.generateVariants(shop.owner, product.id, { priceMinor: '100' });
    expect(made.variants).toHaveLength(100);
    expect(await variantCount(product.id)).toBe(100);
  });

  it('refuses 101 values of one option, and a fourth option', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Edges' });
    await expect(rig.catalog.setOptions(shop.owner, product.id, [option('A', 101)])).rejects.toMatchObject({ code: 'catalog.variant_cap', details: { count: 101 } });
    await expect(rig.catalog.setOptions(shop.owner, product.id, [option('A', 1), option('B', 1), option('C', 1), option('D', 1)])).rejects.toMatchObject({ code: 'catalog.options_too_many' });
  });

  it('refuses a second 125 reached by a change: options already at 100, then a bigger list', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'Grows' });
    await rig.catalog.setOptions(shop.owner, product.id, [option('A', 10), option('B', 10)]);
    await rig.catalog.generateVariants(shop.owner, product.id, { priceMinor: '1' });
    await expect(rig.catalog.setOptions(shop.owner, product.id, [option('A', 10), option('B', 13)])).rejects.toMatchObject({ code: 'catalog.variant_cap', details: { count: 130 } });
    expect(await variantCount(product.id)).toBe(100);
  });

  it('is held by the database too: a 101st variant inserted by hand is refused', async () => {
    const product = await rig.catalog.createProduct(shop.owner, { titleEn: 'By hand' });
    await rig.catalog.setOptions(shop.owner, product.id, [option('A', 10), option('B', 10)]);
    await rig.catalog.generateVariants(shop.owner, product.id, { priceMinor: '1' });
    await expect(
      rig.stores.td.admin.query(`INSERT INTO catalog_variants (store_id, id, product_id, price_amount) VALUES ($1, gen_random_uuid(), $2, 5)`, [shop.storeId, product.id]),
    ).rejects.toThrow(/catalog\.variant_cap/);
    expect(await variantCount(product.id)).toBe(100);
  });
});
