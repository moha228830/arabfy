// A storefront data module for the section-library test (design-system.md section 4): the pool loads it in place of the real one.
// The store `empty` has no products, no collections and no content, which is what "empty data" means for a section.
import type { Locale } from '../../src/modules/themes/domain/contract.ts';
import type { DataSourceRef } from '../../src/modules/themes/domain/render-types.ts';
import type { StorefrontData } from '../../src/modules/themes/domain/storefront-data.ts';
import type { OpenedStorefront } from '../../src/modules/themes/infra/data/opened.ts';

const none = { items: [], page: 1, pageSize: 12, total: 0 } as const;

function emptyStore(locale: Locale): StorefrontData {
  return {
    shop: () => Promise.resolve({ name: locale === 'ar' ? 'متجر' : 'Shop', currency: 'QAR', locales: ['ar', 'en'], primaryLocale: 'ar', email: undefined, phone: undefined, whatsapp: undefined, description: '', logo: undefined, taxesIncluded: false }),
    product: () => Promise.resolve(undefined),
    collection: () => Promise.resolve(undefined),
    collections: () => Promise.resolve(none),
    collectionProducts: () => Promise.resolve(none),
    allProducts: () => Promise.resolve(none),
    contentEntries: () => Promise.resolve(none),
    page: () => Promise.resolve(undefined),
    search: () => Promise.resolve(none),
  };
}

export function openStorefrontData(_ref: DataSourceRef, locale: Locale): Promise<OpenedStorefront> {
  return Promise.resolve({ data: emptyStore(locale), close: () => Promise.resolve() });
}
