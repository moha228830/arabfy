// Shared by the m22 catalog tests: a published product with one variant, made through the catalog's own use cases.
import { makeVariantVia, type MadeVariant } from '../checkout/kit.ts';
import type { CatalogRig, Shop } from './kit.ts';

export interface Item extends MadeVariant {
  readonly handle: string;
}

/** A published product of one variant at `priceMinor` (stock untracked unless given). */
export async function item(rig: CatalogRig, shop: Shop, priceMinor: bigint, stock?: number): Promise<Item> {
  const made = await makeVariantVia(rig.catalog, shop.owner, { priceMinor, ...(stock === undefined ? {} : { stock }) });
  const product = await rig.catalog.getProduct(shop.owner, made.productId);
  return { ...made, handle: product.handle };
}
