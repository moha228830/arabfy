// A storefront data module for a store that has just started from a ready theme
// (spec 12.1): no collections, no content and no pages of its own; the products
// are the ones the store id names, `fresh-0` or `fresh-3`. The render pool loads
// it inside a worker through its `dataModule` option.
import type { Locale } from '../../src/modules/themes/domain/contract.ts';
import type { DataSourceRef } from '../../src/modules/themes/domain/render-types.ts';
import type { MoneyView, PageRequest, Paginated, ProductView, StorefrontData } from '../../src/modules/themes/domain/storefront-data.ts';
import type { OpenedStorefront } from '../../src/modules/themes/infra/data/opened.ts';

/** What an AI job's `upsert_pages` stores: plain text, with markup it should not have, blank lines between paragraphs. */
export const PAGE_BODY = 'We start <script>alert(1)</script> early.\n\nSecond <b>paragraph</b> & more\nsame paragraph, next line.\n\n\n\nThird paragraph.';

export const FRESH_TITLES = ['Rose Soap', 'Oud Candle', 'Amber Mist'] as const;

const money = (minor: number): MoneyView => ({ amount: String(minor), currency: 'QAR' });

function product(handle: string, title: string, n: number): ProductView {
  return {
    id: `prd_${handle}`,
    handle,
    title,
    description: `About ${title}`,
    images: [{ src: `/media/${handle}.png`, alt: title, width: 800, height: 400 }],
    options: [],
    variants: [{ id: `var_${handle}`, title: 'Default', options: [], price: money(12500 + n), compareAtPrice: undefined, sku: undefined, available: true }],
    available: true,
    priceMin: money(12500 + n),
    priceMax: money(12500 + n),
    fields: {},
  };
}

const THREE: readonly ProductView[] = FRESH_TITLES.map((title, i) => product(title.toLowerCase().replace(' ', '-'), title, i + 1));

function slice<T>(items: readonly T[], request: PageRequest): Paginated<T> {
  const size = Math.max(request.pageSize, 1);
  const page = Math.max(request.page, 1);
  return { items: items.slice((page - 1) * size, page * size), page, pageSize: size, total: items.length };
}

export function openStorefrontData(ref: DataSourceRef, locale: Locale): Promise<OpenedStorefront> {
  const products = ref.kind === 'store' && ref.storeId === 'fresh-3' ? THREE : [];
  const data: StorefrontData = {
    shop: () => Promise.resolve({ name: locale === 'ar' ? 'متجر الورد' : 'Rose Shop', currency: 'QAR', locales: ['ar', 'en'], primaryLocale: 'ar', email: undefined, phone: undefined, whatsapp: '+97450001234', description: '', logo: undefined, taxesIncluded: false }),
    product: (handle) => Promise.resolve(products.find((p) => p.handle === handle)),
    collection: () => Promise.resolve(undefined),
    collections: (page) => Promise.resolve(slice([], page)),
    collectionProducts: () => Promise.resolve(slice([], { page: 1, pageSize: 1 })),
    allProducts: (page) => Promise.resolve(slice(products, page)),
    contentEntries: (_type, page) => Promise.resolve(slice([], page)),
    page: (handle) => Promise.resolve(handle === 'about' ? { handle, title: 'About', body: PAGE_BODY, template: 'page' } : undefined),
    search: (_query, page) => Promise.resolve(slice([], page)),
  };
  return Promise.resolve({ data, close: () => Promise.resolve() });
}
