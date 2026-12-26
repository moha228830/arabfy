// What the sample store holds of the catalog of spec 18.5, so the gate and the previews draw add-ons, custom fields,
// a pre-order notice, a product sold by weight, a variant picture and nested collections with a filter. Arabic first.
import type { Locale } from '../../domain/contract.ts';
import type { AddonGroupView, AttributeView, CollectionLink, FilterView, MoneyView, ProductView } from '../../domain/storefront-data.ts';
import { SAMPLE_CURRENCY, SAMPLE_SHOP } from './sample-data.ts';
import type { Bilingual } from './sample-products.ts';

const pick = (text: Bilingual, locale: Locale): string => (locale === 'ar' ? text[0] : text[1]);
const money = (minor: number): MoneyView => ({ amount: String(minor), currency: SAMPLE_CURRENCY });

const FAMILIES: readonly { readonly value: string; readonly label: Bilingual }[] = [
  { value: 'woody', label: ['خشبي', 'Woody'] },
  { value: 'floral', label: ['زهري', 'Floral'] },
];

const FAMILY_OF: Readonly<Record<string, string>> = { 'amber-gold': 'woody', 'sandalwood': 'woody', 'white-jasmine': 'floral', 'taif-rose': 'floral' };

function attribute(key: string, name: Bilingual, type: AttributeView['type'], value: Bilingual, raw: string, locale: Locale): AttributeView {
  return { key, name: pick(name, locale), type, value: pick(value, locale), raw };
}

function giftWrap(locale: Locale): AddonGroupView[] {
  return [
    {
      id: 'grp_wrap',
      name: pick(['التغليف', 'Gift wrap'], locale),
      min: 0,
      max: 1,
      required: false,
      options: [
        { id: 'opt_wrap_paper', name: pick(['ورق هدايا', 'Wrapping paper'], locale), price: money(500) },
        { id: 'opt_wrap_box', name: pick(['صندوق مع شريط', 'Box with ribbon'], locale), price: money(1500) },
      ],
    },
    { id: 'grp_card', name: pick(['بطاقة', 'Card'], locale), min: 1, max: 1, required: true, options: [{ id: 'opt_card_none', name: pick(['بدون بطاقة', 'No card'], locale), price: money(0) }, { id: 'opt_card_print', name: pick(['بطاقة مطبوعة', 'Printed card'], locale), price: money(300) }] },
  ];
}

/** The catalog fields of the sample product `handle`, to add to its view. */
export function productExtras(handle: string, locale: Locale): Partial<ProductView> {
  const family = FAMILY_OF[handle];
  const familyLabel = FAMILIES.find((f) => f.value === family)?.label;
  return {
    brand: pick(SAMPLE_SHOP.name, locale),
    tags: handle.includes('gift') ? [locale === 'ar' ? 'هدية' : 'gift'] : [],
    preorder: handle === 'oud-gift-box',
    ...(handle === 'oud-gift-box' ? { preorderExpectedOn: '2027-02-01' } : {}),
    soldByWeight: handle === 'royal-bakhoor',
    unit: handle === 'royal-bakhoor' ? pick(['غرام', 'g'], locale) : '',
    buyStep: handle === 'royal-bakhoor' ? 10 : 1,
    buyMin: handle === 'royal-bakhoor' ? 10 : 1,
    ...(handle === 'royal-bakhoor' ? { buyMax: 500 } : {}),
    addonGroups: handle === 'perfume-gift-set' ? giftWrap(locale) : [],
    attributes: [
      ...(family === undefined || familyLabel === undefined ? [] : [attribute('family', ['العائلة العطرية', 'Fragrance family'], 'choice', familyLabel, pick(familyLabel, locale), locale)]),
      ...(handle === 'perfume-gift-set' ? [attribute('handmade', ['صناعة يدوية', 'Handmade'], 'boolean', ['نعم', 'Yes'], 'true', locale)] : []),
    ],
  };
}

/** The sample's nested collections: Best Sellers sits under Perfumes. */
export function collectionLinks(handle: string, titles: Readonly<Record<string, string>>): { parent?: CollectionLink; children: readonly CollectionLink[] } {
  const link = (h: string): CollectionLink => ({ handle: h, title: titles[h] ?? h });
  if (handle === 'bestsellers') return { parent: link('perfumes'), children: [] };
  if (handle === 'perfumes') return { children: [link('bestsellers')] };
  return { children: [] };
}

export function collectionFilters(handle: string, locale: Locale): readonly FilterView[] {
  return handle === 'perfumes' ? [{ key: 'family', name: pick(['العائلة العطرية', 'Fragrance family'], locale), type: 'choice', options: FAMILIES.map((f) => ({ value: pick(f.label, locale), label: pick(f.label, locale) })) }] : [];
}

/** Whether a sample product passes the filters a visitor picked (only `family` is a filter of the sample). */
export function passesFilters(product: ProductView, filters: Readonly<Record<string, string>>): boolean {
  return Object.entries(filters).every(([key, value]) => key !== 'family' || product.attributes?.some((a) => a.key === 'family' && a.raw === value) === true);
}
