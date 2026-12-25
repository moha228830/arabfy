import { describe, expect, it } from 'vitest';
import { LIMITS, type Locale } from '../../src/modules/themes/domain/contract.ts';
import type { Paginated, ProductView, StorefrontData } from '../../src/modules/themes/domain/storefront-data.ts';
import { openSampleStorefront } from '../../src/modules/themes/infra/data/sample-storefront.ts';
import { PRODUCT_SEEDS } from '../../src/modules/themes/infra/data/sample-products.ts';

const ARABIC = /[؀-ۿ]/u;
const LATIN = /[A-Za-z]/u;
/** Keys that carry machine values (handles, ids, paths), not text a visitor reads. */
const MACHINE_KEYS = new Set(['id', 'handle', 'key', 'raw', 'param', 'src', 'sku', 'currency', 'email', 'type', 'template', 'kind', 'amount', 'locales', 'primaryLocale']);

async function withStore<T>(locale: Locale, run: (data: StorefrontData) => Promise<T>): Promise<T> {
  const opened = await openSampleStorefront(locale);
  try {
    return await run(opened.data);
  } finally {
    await opened.close();
  }
}

async function allProducts(data: StorefrontData): Promise<ProductView[]> {
  const result = await data.allProducts({ page: 1, pageSize: LIMITS.itemsPerPage });
  return [...result.items];
}

const unpublished = PRODUCT_SEEDS.filter((seed) => seed.status !== 'active');

function texts(value: unknown, key = ''): string[] {
  if (typeof value === 'string') return MACHINE_KEYS.has(key) ? [] : [value];
  if (Array.isArray(value)) return value.flatMap((item: unknown) => texts(item, key));
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([k, v]) => texts(v, k));
  }
  return [];
}

function idsOf(locale: Locale): Promise<string[]> {
  return withStore(locale, async (data) => {
    const products = await allProducts(data);
    const collections = (await data.collections({ page: 1, pageSize: 48 })).items;
    const entries = [
      ...(await data.contentEntries('branches', { page: 1, pageSize: 48 })).items,
      ...(await data.contentEntries('faq', { page: 1, pageSize: 48 })).items,
    ];
    return [
      ...products.flatMap((p) => [p.id, p.handle, ...p.variants.map((v) => v.id)]),
      ...collections.flatMap((c) => [c.id, c.handle]),
      ...entries.map((e) => e.id),
    ];
  });
}

function textsOf(locale: Locale): Promise<string[]> {
  return withStore(locale, async (data) => [
    ...texts(await data.shop()),
    ...texts(await allProducts(data)),
    ...texts((await data.collections({ page: 1, pageSize: 48 })).items),
    ...texts((await data.contentEntries('branches', { page: 1, pageSize: 48 })).items),
    ...texts((await data.contentEntries('faq', { page: 1, pageSize: 48 })).items),
    ...texts(await data.page('about')),
    ...texts(await data.page('shipping')),
  ]);
}

function find(locale: Locale, query: string): Promise<string[]> {
  return withStore(locale, async (data) => (await data.search(query, { page: 1, pageSize: 48 })).items.map((p) => p.handle));
}

describe('sample store: published data only', () => {
  it('has draft and archived products in its seed, so the checks below mean something', () => {
    expect(unpublished.filter((s) => s.status === 'draft').length).toBeGreaterThanOrEqual(2);
    expect(unpublished.filter((s) => s.status === 'archived').length).toBeGreaterThanOrEqual(2);
  });

  it('lists about 24 active products and none of the unpublished ones', async () => {
    await withStore('en', async (data) => {
      const products = await allProducts(data);
      expect(products).toHaveLength(24);
      const handles = new Set(products.map((p) => p.handle));
      for (const seed of unpublished) expect(handles.has(seed.handle)).toBe(false);
    });
  });

  it('returns undefined for an unpublished or unknown handle', async () => {
    await withStore('en', async (data) => {
      for (const seed of unpublished) expect(await data.product(seed.handle)).toBeUndefined();
      expect(await data.product('no-such-product')).toBeUndefined();
      expect(await data.collection('no-such-collection')).toBeUndefined();
      expect(await data.page('no-such-page')).toBeUndefined();
    });
  });

  it.each(['ar', 'en'] as const)('never finds an unpublished product by search or in a collection (%s)', async (locale) => {
    await withStore(locale, async (data) => {
      const titleIndex = locale === 'ar' ? 0 : 1;
      for (const seed of unpublished) {
        const found = await data.search(seed.title[titleIndex], { page: 1, pageSize: 48 });
        expect(found.items.map((p) => p.handle)).not.toContain(seed.handle);
      }
      const collections = await data.collections({ page: 1, pageSize: 48 });
      expect(collections.items.length).toBe(4);
      for (const collection of collections.items) {
        const inside = await data.collectionProducts(collection.handle, { page: 1, pageSize: 48 });
        for (const seed of unpublished) expect(inside.items.map((p) => p.handle)).not.toContain(seed.handle);
        expect(collection.productCount).toBe(inside.total);
        expect(inside.total).toBeGreaterThan(0);
      }
    });
  });

  it('has variants with some unavailable and some on sale, and hides nothing else', async () => {
    await withStore('en', async (data) => {
      const variants = (await allProducts(data)).flatMap((p) => p.variants);
      expect(variants.some((v) => !v.available)).toBe(true);
      expect(variants.some((v) => v.compareAtPrice !== undefined)).toBe(true);
      for (const v of variants) expect(v.price.amount).toMatch(/^\d+$/u);
      for (const p of await allProducts(data)) {
        expect(p.available).toBe(p.variants.some((v) => v.available));
        expect(p.images.length).toBeGreaterThan(0);
      }
    });
  });
});

describe('sample store: pagination', () => {
  it('splits 24 products into pages of 10, 10 and 4', async () => {
    await withStore('en', async (data) => {
      const sizes: number[] = [];
      const seen = new Set<string>();
      for (const page of [1, 2, 3]) {
        const result: Paginated<ProductView> = await data.allProducts({ page, pageSize: 10 });
        expect(result.total).toBe(24);
        expect(result.page).toBe(page);
        sizes.push(result.items.length);
        for (const p of result.items) seen.add(p.id);
      }
      expect(sizes).toEqual([10, 10, 4]);
      expect(seen.size).toBe(24);
      expect((await data.allProducts({ page: 4, pageSize: 10 })).items).toEqual([]);
    });
  });

  it('clamps page size to 1..LIMITS.itemsPerPage and page to at least 1', async () => {
    await withStore('en', async (data) => {
      const big = await data.allProducts({ page: 1, pageSize: 1000 });
      expect(big.pageSize).toBe(LIMITS.itemsPerPage);
      expect(big.items).toHaveLength(24);
      const small = await data.allProducts({ page: 0, pageSize: 0 });
      expect(small.pageSize).toBe(1);
      expect(small.page).toBe(1);
      expect(small.items).toHaveLength(1);
    });
  });

  it('paginates content entries and collections too', async () => {
    await withStore('en', async (data) => {
      const branches = await data.contentEntries('branches', { page: 1, pageSize: 2 });
      expect(branches.total).toBe(3);
      expect(branches.items).toHaveLength(2);
      expect((await data.contentEntries('faq', { page: 1, pageSize: 48 })).total).toBeGreaterThan(0);
      expect((await data.contentEntries('unknown', { page: 1, pageSize: 48 })).items).toEqual([]);
      expect((await data.collections({ page: 2, pageSize: 3 })).items).toHaveLength(1);
      expect((await data.collectionProducts('no-such', { page: 1, pageSize: 10 })).items).toEqual([]);
    });
  });
});

describe('sample store: both locales', () => {
  it('gives the same ids and handles in ar and en', async () => {
    const [ar, en] = [await idsOf('ar'), await idsOf('en')];
    expect(ar.length).toBeGreaterThan(60);
    expect(ar).toEqual(en);
  });

  it('keeps Arabic out of the English data and Latin letters out of the Arabic data', async () => {
    const en = await textsOf('en');
    const ar = await textsOf('ar');
    expect(en.length).toBeGreaterThan(100);
    expect(en.filter((s) => ARABIC.test(s))).toEqual([]);
    expect(ar.filter((s) => LATIN.test(s))).toEqual([]);
    expect(ar.some((s) => ARABIC.test(s))).toBe(true);
  });

  it('serves the shop and pages in the requested locale', async () => {
    const ar = await withStore('ar', async (d) => ({ shop: await d.shop(), about: await d.page('about') }));
    const en = await withStore('en', async (d) => ({ shop: await d.shop(), about: await d.page('about') }));
    expect(ar.shop.name).not.toBe(en.shop.name);
    expect(ar.shop.currency).toBe('QAR');
    expect(ar.shop.locales).toEqual(['ar', 'en']);
    expect(ar.about?.title).not.toBe(en.about?.title);
    expect((await withStore('en', (d) => d.page('shipping')))?.handle).toBe('shipping');
  });
});

describe('sample store: search', () => {

  it('treats alef variants alike: ابيض finds أبيض', async () => {
    expect(await find('ar', 'ياسمين ابيض')).toContain('white-jasmine');
    expect(await find('ar', 'ياسمين إبيض')).toContain('white-jasmine');
  });

  it('treats teh marbuta and heh alike: زهره finds زهرة', async () => {
    expect(await find('ar', 'زهره البرتقال')).toContain('orange-blossom');
  });

  it('treats alef maksura and yeh alike: الندي finds الندى', async () => {
    expect(await find('ar', 'عبير الندي')).toContain('morning-dew');
  });

  it('ignores diacritics and tatweel in the query', async () => {
    expect(await find('ar', 'عَنْبَر')).toContain('amber-gold');
    expect(await find('ar', 'عنــبر')).toContain('amber-gold');
  });

  it('matches every word of the query, case-insensitively in English', async () => {
    expect(await find('en', 'AMBER gold')).toContain('amber-gold');
    expect(await find('en', 'amber zzzz')).toEqual([]);
    expect(await find('en', '   ')).toEqual([]);
  });
});

describe('sample store: close', () => {
  it('is a no-op that can be called twice', async () => {
    const opened = await openSampleStorefront('en');
    await opened.close();
    await expect(opened.close()).resolves.toBeUndefined();
  });
});
