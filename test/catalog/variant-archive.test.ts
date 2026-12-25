// CAT-9: a variant that has been sold is never deleted: removing its value archives it, and an archived or
// switched-off combination is not on the storefront and cannot enter a cart or an order.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import type { OptionDef } from '../../src/modules/catalog/index.ts';
import { createCheckoutRig, seedZone, type CheckoutRig, type CheckoutShop } from '../checkout/kit.ts';
import { orderFor, productWithVariants, viewRows } from './kit.ts';

let rig: CheckoutRig;
let shop: CheckoutShop;
let zoneId: string;

beforeAll(async () => {
  rig = await createCheckoutRig();
  shop = await rig.newShop();
  zoneId = await seedZone(rig, shop, { feeMinor: 0n });
});

afterAll(async () => {
  await rig.close();
});

const SIZE = { nameEn: 'Size', valuesEn: ['S', 'M'], valuesAr: ['صغير', 'وسط'] };

async function published(): Promise<Awaited<ReturnType<typeof productWithVariants>>> {
  const product = await productWithVariants(rig.catalog, shop, [SIZE]);
  await rig.catalog.catalog.publishProduct(shop.owner, product.id);
  return product;
}

function onlyFirst(product: { readonly options: readonly OptionDef[] }): OptionDef[] {
  return product.options.map((o) => ({ ...o, valuesAr: o.valuesAr.slice(0, 1), valuesEn: o.valuesEn.slice(0, 1), valueIds: (o.valueIds ?? []).slice(0, 1) }));
}

async function rowOf(variantId: string): Promise<{ archived_at: Date | null } | undefined> {
  return (await rig.catalog.stores.td.admin.query<{ archived_at: Date | null }>('SELECT archived_at FROM catalog_variants WHERE id = $1', [variantId])).rows[0];
}

async function storefrontIds(productId: string): Promise<string[]> {
  const rows = await viewRows<{ id: string }>(rig.catalog, shop.storeId, 'SELECT id FROM pub_catalog_variants WHERE product_id = $1', [productId]);
  return rows.map((r) => r.id);
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('CAT-9: archiving instead of deleting', () => {
  it('archives the variant of a removed value when orders name it, and deletes it when none does', async () => {
    const sold = await published();
    const [small, medium] = sold.variants;
    if (small === undefined || medium === undefined) throw new Error('no variants');
    await orderFor(rig.catalog, shop, sold.id, medium.id);

    await rig.catalog.catalog.setOptions(shop.owner, sold.id, onlyFirst(sold));
    const after = await rig.catalog.catalog.generateVariants(shop.owner, sold.id, { priceMinor: '1' });

    expect(after.variants.map((v) => v.id)).toEqual([small.id]);
    expect((await rowOf(medium.id))?.archived_at).toBeInstanceOf(Date);
    expect(await storefrontIds(sold.id)).toEqual([small.id]);

    const unsold = await published();
    const gone = unsold.variants[1];
    await rig.catalog.catalog.setOptions(shop.owner, unsold.id, onlyFirst(unsold));
    await rig.catalog.catalog.generateVariants(shop.owner, unsold.id, { priceMinor: '1' });
    expect(gone === undefined ? 'missing' : await rowOf(gone.id)).toBeUndefined();
  });

  it('keeps the stock rows and the order lines of an archived variant', async () => {
    const product = await published();
    const medium = product.variants[1];
    if (medium === undefined) throw new Error('no variant');
    await rig.catalog.catalog.setStock(shop.owner, { variantId: medium.id, available: 4 });
    await orderFor(rig.catalog, shop, product.id, medium.id);
    await rig.catalog.catalog.setOptions(shop.owner, product.id, onlyFirst(product));
    await rig.catalog.catalog.generateVariants(shop.owner, product.id, { priceMinor: '1' });
    const admin = rig.catalog.stores.td.admin;
    expect((await admin.query('SELECT 1 FROM inventory_levels WHERE variant_id = $1', [medium.id])).rowCount).toBe(1);
    expect((await admin.query('SELECT 1 FROM order_lines WHERE variant_id = $1', [medium.id])).rowCount).toBe(1);
  });

  it('lets the same name come back as a new variant next to the archived one', async () => {
    const product = await published();
    const medium = product.variants[1];
    if (medium === undefined) throw new Error('no variant');
    await orderFor(rig.catalog, shop, product.id, medium.id);
    await rig.catalog.catalog.setOptions(shop.owner, product.id, onlyFirst(product));
    await rig.catalog.catalog.generateVariants(shop.owner, product.id, { priceMinor: '1' });
    await rig.catalog.catalog.setOptions(shop.owner, product.id, [{ ...SIZE, nameAr: 'Size', valueIds: [product.options[0]?.valueIds?.[0] ?? null, null] }]);
    const again = await rig.catalog.catalog.generateVariants(shop.owner, product.id, { priceMinor: '2' });
    expect(again.variants).toHaveLength(2);
    expect(again.variants.map((v) => v.id)).not.toContain(medium.id);
  });

  it('keeps a product published while a variant of it is archived', async () => {
    const product = await published();
    const medium = product.variants[1];
    if (medium === undefined) throw new Error('no variant');
    await orderFor(rig.catalog, shop, product.id, medium.id);
    await rig.catalog.catalog.setOptions(shop.owner, product.id, onlyFirst(product));
    await rig.catalog.catalog.generateVariants(shop.owner, product.id, { priceMinor: '1' });
    const count = await rig.catalog.stores.td.admin.query<{ variant_count: number }>('SELECT variant_count FROM catalog_products WHERE id = $1', [product.id]);
    expect(count.rows[0]?.variant_count).toBe(1);
  });
});

describe('CAT-9: a switched-off combination', () => {
  it('is not on the storefront, cannot be put in an order, and comes back when switched on', async () => {
    const product = await published();
    const [small, medium] = product.variants;
    if (small === undefined || medium === undefined) throw new Error('no variants');

    const off = await rig.catalog.catalog.updateVariant(shop.owner, product.id, medium.id, { disabled: true });
    expect(off.variants.find((v) => v.id === medium.id)?.disabled).toBe(true);
    expect(await storefrontIds(product.id)).toEqual([small.id]);
    const line = { variantId: medium.id, quantity: 1 };
    expect(await refusal(rig.priceAndHold(shop, randomUUID(), { lines: [line], zoneId, paymentMethod: 'manual' }))).toBe('checkout.product_unavailable');
    expect((await rig.priceAndHold(shop, randomUUID(), { lines: [{ variantId: small.id, quantity: 1 }], zoneId, paymentMethod: 'manual' })).lines).toHaveLength(1);
    const cart = { subdomain: shop.subdomain, token: undefined, quantity: 1 };
    expect(await refusal(rig.service.addToCart({ ...cart, variantId: medium.id }))).toBe('checkout.product_unavailable');
    expect((await rig.service.addToCart({ ...cart, variantId: small.id })).cart.lines).toHaveLength(1);

    await rig.catalog.catalog.updateVariant(shop.owner, product.id, medium.id, { disabled: false });
    expect(await storefrontIds(product.id)).toHaveLength(2);
    await rig.priceAndHold(shop, randomUUID(), { lines: [line], zoneId, paymentMethod: 'manual' });
  });

  it('is refused at the cart for a combination that was archived', async () => {
    const product = await published();
    const medium = product.variants[1];
    if (medium === undefined) throw new Error('no variant');
    await orderFor(rig.catalog, shop, product.id, medium.id);
    await rig.catalog.catalog.setOptions(shop.owner, product.id, onlyFirst(product));
    await rig.catalog.catalog.generateVariants(shop.owner, product.id, { priceMinor: '1' });
    expect(await refusal(rig.priceAndHold(shop, randomUUID(), { lines: [{ variantId: medium.id, quantity: 1 }], zoneId, paymentMethod: 'manual' }))).toBe('checkout.product_unavailable');
  });
});
