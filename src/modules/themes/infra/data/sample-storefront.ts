// The fixed sample store (spec §11.5 "بيانات الفحص"): deterministic, in memory,
// served in the requested locale. It follows the same rules as every
// StorefrontData: published data only, paginated, a missing handle is undefined.
import { LIMITS, type Locale } from '../../domain/contract.ts';
import type {
  CollectionView,
  ContentEntryView,
  ImageView,
  MoneyView,
  PageRequest,
  PageView,
  Paginated,
  ProductView,
  ShopView,
  StorefrontData,
  VariantView,
} from '../../domain/storefront-data.ts';
import {
  COLLECTION_SEEDS,
  CONTENT_SEEDS,
  PAGE_SEEDS,
  SAMPLE_CURRENCY,
  SAMPLE_SHOP,
  type CollectionSeed,
} from './sample-data.ts';
import { PRODUCT_SEEDS, type Bilingual, type ImageKey, type ProductSeed } from './sample-products.ts';
import { collectionFilters, collectionLinks, passesFilters, productExtras } from './sample-extras.ts';
import type { OpenedStorefront } from './opened.ts';

const IMAGE_SIZE = 600;
const SIZES: readonly { readonly ml: number; readonly percent: number }[] = [
  { ml: 30, percent: 60 },
  { ml: 50, percent: 100 },
  { ml: 100, percent: 170 },
];
const OPTION_NAME: Bilingual = ['الحجم', 'Size'];
const DEFAULT_TITLE: Bilingual = ['افتراضي', 'Default'];

const pick = (text: Bilingual, locale: Locale): string => (locale === 'ar' ? text[0] : text[1]);

const money = (minor: number): MoneyView => ({ amount: String(minor), currency: SAMPLE_CURRENCY });

function image(key: ImageKey, alt: string): ImageView {
  return { src: `/sample-media/${key}.png`, alt, width: IMAGE_SIZE, height: IMAGE_SIZE };
}

/** Search text: alefs, teh marbuta, alef maksura, diacritics, tatweel and digits made uniform (spec §9.3). */
export function normalizeSearch(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[ً-ٰٟـ]/gu, '')
    .replace(/[أإآ]/gu, 'ا')
    .replace(/ة/gu, 'ه')
    .replace(/ى/gu, 'ي')
    .replace(/[٠-٩]/gu, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .toLowerCase()
    .trim();
}

function paginate<T>(items: readonly T[], request: PageRequest): Paginated<T> {
  const pageSize = Math.min(Math.max(Math.trunc(request.pageSize) || 1, 1), LIMITS.itemsPerPage);
  const page = Math.max(Math.trunc(request.page) || 1, 1);
  return { items: items.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: items.length };
}

function variantsOf(seed: ProductSeed, index: number, locale: Locale): VariantView[] {
  const sizes = seed.kind === 'sized' ? SIZES : [{ ml: 0, percent: 100 }];
  return sizes.map((size, position) => {
    const price = Math.round((seed.price * size.percent) / 100);
    const title = seed.kind === 'sized' ? `${size.ml} ${locale === 'ar' ? 'مل' : 'ml'}` : pick(DEFAULT_TITLE, locale);
    const last = position === sizes.length - 1;
    return {
      id: `var_${index + 1}_${position + 1}`,
      title,
      options: seed.kind === 'sized' ? [title] : [],
      price: money(price),
      compareAtPrice: seed.sale ? money(Math.round((price * 125) / 100)) : undefined,
      sku: `SKU-${index + 1}-${position + 1}`,
      available: seed.out === 'none' || (seed.out === 'last' && !last),
      // The first size of a sized product shows the second picture of the product as its own.
      ...(seed.kind === 'sized' && position === 0 ? { image: image('box', title) } : {}),
    };
  });
}

function productView(seed: ProductSeed, index: number, locale: Locale): ProductView {
  const title = pick(seed.title, locale);
  const variants = variantsOf(seed, index, locale);
  const prices = variants.map((v) => Number(v.price.amount));
  const images = [image(seed.image, title), ...(seed.kind === 'sized' ? [image('box', title)] : [])];
  return {
    id: `prd_${index + 1}`,
    handle: seed.handle,
    title,
    description: pick(seed.description, locale),
    images,
    options: seed.kind === 'sized' ? [pick(OPTION_NAME, locale)] : [],
    variants,
    available: variants.some((v) => v.available),
    priceMin: money(Math.min(...prices)),
    priceMax: money(Math.max(...prices)),
    fields: {},
    ...productExtras(seed.handle, locale),
  };
}

const find = (handle: string): CollectionSeed | undefined => COLLECTION_SEEDS.find((c) => c.handle === handle);

function build(locale: Locale): StorefrontData {
  // Only active products are ever turned into a view: nothing below can leak the rest.
  const published = new Map<string, ProductView>();
  PRODUCT_SEEDS.forEach((seed, index) => {
    if (seed.status === 'active') published.set(seed.handle, productView(seed, index, locale));
  });
  const productsIn = (collection: CollectionSeed): ProductView[] =>
    collection.products.flatMap((handle) => published.get(handle) ?? []);

  const collectionView = (seed: CollectionSeed, index: number): CollectionView => ({
    id: `col_${index + 1}`,
    handle: seed.handle,
    title: pick(seed.title, locale),
    description: pick(seed.description, locale),
    image: image(seed.image, pick(seed.title, locale)),
    productCount: productsIn(seed).length,
    fields: {},
    ...collectionLinks(seed.handle, Object.fromEntries(COLLECTION_SEEDS.map((c) => [c.handle, pick(c.title, locale)]))),
    filters: collectionFilters(seed.handle, locale),
  });
  const collections = COLLECTION_SEEDS.map(collectionView);

  const shop: ShopView = {
    name: pick(SAMPLE_SHOP.name, locale),
    currency: SAMPLE_CURRENCY,
    locales: ['ar', 'en'],
    primaryLocale: 'ar',
    email: SAMPLE_SHOP.email,
    phone: SAMPLE_SHOP.phone,
    whatsapp: SAMPLE_SHOP.whatsapp,
    description: pick(SAMPLE_SHOP.description, locale),
    logo: undefined,
    taxesIncluded: false,
  };

  const searchable = [...published.values()].map((product) => ({
    product,
    text: normalizeSearch(`${product.title} ${product.description} ${product.variants.map((v) => v.sku ?? '').join(' ')}`),
  }));

  return {
    shop: () => Promise.resolve(shop),
    product: (handle) => Promise.resolve(published.get(handle)),
    collection: (handle) => {
      const index = COLLECTION_SEEDS.findIndex((c) => c.handle === handle);
      return Promise.resolve(collections[index]);
    },
    collections: (page) => Promise.resolve(paginate(collections, page)),
    collectionProducts: (handle, page, filters = {}) => {
      const seed = find(handle);
      return Promise.resolve(paginate(seed === undefined ? [] : productsIn(seed).filter((p) => passesFilters(p, filters)), page));
    },
    allProducts: (page) => Promise.resolve(paginate([...published.values()], page)),
    contentEntries: (type, page) => {
      const entries: ContentEntryView[] = (CONTENT_SEEDS[type] ?? []).map((entry) => ({
        id: entry.id,
        type,
        fields: Object.fromEntries(Object.entries(entry.fields).map(([name, text]) => [name, pick(text, locale)])),
      }));
      return Promise.resolve(paginate(entries, page));
    },
    page: (handle) => {
      const seed = PAGE_SEEDS.find((p) => p.handle === handle);
      const view: PageView | undefined =
        seed && { handle: seed.handle, title: pick(seed.title, locale), body: pick(seed.body, locale), template: 'page' };
      return Promise.resolve(view);
    },
    search: (query, page) => {
      const words = normalizeSearch(query).split(/\s+/u).filter((w) => w !== '');
      const hits = words.length === 0 ? [] : searchable.filter((entry) => words.every((w) => entry.text.includes(w)));
      return Promise.resolve(paginate(hits.map((entry) => entry.product), page));
    },
  };
}

export function openSampleStorefront(locale: Locale): Promise<OpenedStorefront> {
  return Promise.resolve({ data: build(locale), close: () => Promise.resolve() });
}
