// Shared by the add-on tests of the checkout: a product with groups of add-ons, made through the catalog's own use cases.
import type { Actor } from '../../src/kernel/actor.ts';
import type { CatalogService } from '../../src/modules/catalog/index.ts';
import type { AddonGroupInput } from '../../src/modules/catalog/domain/addons.ts';
import type { HttpKit, Merchant } from './http-kit.ts';
import { makeVariantVia, type MadeVariant, type VariantSpec } from './kit.ts';

export interface Burger extends MadeVariant {
  /** Option ids by their English name. */
  readonly option: Readonly<Record<string, string>>;
  /** Group ids by their English name. */
  readonly group: Readonly<Record<string, string>>;
}

export const SIZE_AND_EXTRAS: readonly AddonGroupInput[] = [
  { nameAr: 'الحجم', nameEn: 'Size', minChoices: 1, maxChoices: 1, options: [
    { nameAr: 'وسط', nameEn: 'Medium', priceDeltaMinor: '0' },
    { nameAr: 'كبير', nameEn: 'Large', priceDeltaMinor: '500' },
  ] },
  { nameAr: 'إضافات', nameEn: 'Extras', minChoices: 0, maxChoices: 2, options: [
    { nameAr: 'جبن', nameEn: 'Cheese', priceDeltaMinor: '300' },
    { nameAr: 'بيض', nameEn: 'Egg', priceDeltaMinor: '250' },
    { nameAr: 'مخلل', nameEn: 'Pickles', priceDeltaMinor: '0' },
  ] },
];

/** A product of one variant with add-on groups, made through the catalog the way a merchant would. */
export async function burgerVia(catalog: CatalogService, owner: Actor, spec: VariantSpec, groups: readonly AddonGroupInput[] = SIZE_AND_EXTRAS): Promise<Burger> {
  const made = await makeVariantVia(catalog, owner, spec);
  const saved = await catalog.setAddons(owner, made.productId, groups);
  return {
    ...made,
    option: Object.fromEntries(saved.flatMap((g) => g.options.map((o) => [o.nameEn, o.id] as const))),
    group: Object.fromEntries(saved.map((g) => [g.nameEn, g.id] as const)),
  };
}

export function burger(kit: HttpKit, shop: Merchant, priceMinor: bigint, groups: readonly AddonGroupInput[] = SIZE_AND_EXTRAS): Promise<Burger> {
  return burgerVia(kit.catalog, shop.actor, { priceMinor }, groups);
}
