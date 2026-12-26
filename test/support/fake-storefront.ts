// A fake storefront data module for the renderer tests (spec §11.6). The pool
// loads it inside a worker through its `dataModule` option, in place of
// infra/data/open.ts. It counts opens and closes in a SharedArrayBuffer that the
// test passes as `workerExtra.counters`, so a killed worker's missing close is
// visible from the main thread.
import { workerData } from 'node:worker_threads';
import type { Locale } from '../../src/modules/themes/domain/contract.ts';
import { LIMITS } from '../../src/modules/themes/domain/contract.ts';
import type { RenderRequest, ThemeSource } from '../../src/modules/themes/domain/render-types.ts';
import type { DataSourceRef } from '../../src/modules/themes/domain/render-types.ts';
import type {
  CollectionView,
  ContentEntryView,
  MoneyView,
  PageRequest,
  Paginated,
  ProductView,
  StorefrontData,
} from '../../src/modules/themes/domain/storefront-data.ts';
import type { OpenedStorefront } from '../../src/modules/themes/infra/data/opened.ts';

export const COUNTER = { opens: 0, closes: 1, calls: 2 } as const;

export function newCounters(): SharedArrayBuffer {
  return new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT);
}

export function readCounters(buffer: SharedArrayBuffer): { opens: number; closes: number; calls: number } {
  const view = new Int32Array(buffer);
  return { opens: Atomics.load(view, COUNTER.opens), closes: Atomics.load(view, COUNTER.closes), calls: Atomics.load(view, COUNTER.calls) };
}

function counters(): Int32Array | undefined {
  const data: unknown = workerData;
  if (typeof data !== 'object' || data === null || !('extra' in data)) return undefined;
  const extra: unknown = data.extra;
  if (typeof extra !== 'object' || extra === null || !('counters' in extra)) return undefined;
  return extra.counters instanceof SharedArrayBuffer ? new Int32Array(extra.counters) : undefined;
}

const money = (minor: number): MoneyView => ({ amount: String(minor), currency: 'QAR' });

function product(handle: string, title: string, n: number): ProductView {
  return {
    id: `prd_${handle}`,
    handle,
    title,
    description: `About ${title}`,
    images: [{ src: `/media/${handle}.png`, alt: title, width: 800, height: 400 }],
    options: [],
    variants: [
      { id: `var_${handle}`, title: 'Default', options: [], price: money(12500 + n), compareAtPrice: undefined, sku: undefined, available: true },
    ],
    available: true,
    priceMin: money(12500 + n),
    priceMax: money(12500 + n),
    fields: {},
  };
}

const MANY: readonly ProductView[] = Array.from({ length: 100 }, (_, i) => product(`product-${i + 1}`, `Product ${i + 1}`, i + 1));
const NO_PICTURES: readonly ProductView[] = MANY.slice(0, 12).map((p) => ({ ...p, images: [] }));
const EVIL: readonly ProductView[] = [
  product('evil', '<script>alert(1)</script>', 1),
  product('quote', '" onerror="alert(1)', 2),
];
const BRANCHES: readonly ContentEntryView[] = Array.from({ length: 60 }, (_, i) => ({
  id: `br_${i + 1}`,
  type: 'branches',
  fields: { name: `Branch ${i + 1}` },
}));

function slice<T>(items: readonly T[], request: PageRequest): Paginated<T> {
  const pageSize = Math.min(Math.max(request.pageSize, 1), LIMITS.itemsPerPage);
  const page = Math.max(request.page, 1);
  return { items: items.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: items.length };
}

function collectionView(handle: string, count: number): CollectionView {
  return { id: `col_${handle}`, handle, title: `Collection ${handle}`, description: '', image: undefined, productCount: count, fields: {} };
}

const known = (handle: string): boolean => /^[a-z0-9-]{1,40}$/u.test(handle) && handle !== 'missing';

function build(storeId: string, locale: Locale, calls: Int32Array | undefined): StorefrontData {
  const products = storeId === 'xss' ? EVIL : storeId === 'nopics' ? NO_PICTURES : MANY;
  const hit = (): void => {
    if (calls !== undefined) Atomics.add(calls, COUNTER.calls, 1);
  };
  return {
    shop: () => {
      hit();
      return Promise.resolve({
        name: locale === 'ar' ? 'متجر' : 'Fake Shop',
        currency: 'QAR',
        locales: ['ar', 'en'],
        primaryLocale: 'ar',
        email: undefined,
        phone: undefined,
        whatsapp: undefined,
        description: storeId === 'described' ? 'We sell hand-made soap.' : '',
        logo: undefined,
        taxesIncluded: false,
      });
    },
    product: (handle) => {
      hit();
      return Promise.resolve(products.find((p) => p.handle === handle));
    },
    collection: (handle) => {
      hit();
      return Promise.resolve(known(handle) ? collectionView(handle, products.length) : undefined);
    },
    collections: (page) => {
      hit();
      return Promise.resolve(slice(['x', 'y', 'z'].map((h) => collectionView(h, products.length)), page));
    },
    collectionProducts: (_handle, page) => {
      hit();
      return Promise.resolve(slice(products, page));
    },
    allProducts: (page) => {
      hit();
      return Promise.resolve(slice(products, page));
    },
    contentEntries: (type, page) => {
      hit();
      return Promise.resolve(slice(type === 'branches' ? BRANCHES : [], page));
    },
    page: (handle) => {
      hit();
      return Promise.resolve(handle === 'about' ? { handle, title: 'About', body: 'Line one\n\nLine two', template: 'page' } : undefined);
    },
    search: (query, page) => {
      hit();
      return Promise.resolve(slice(products.filter((p) => p.title.toLowerCase().includes(query.toLowerCase())), page));
    },
  };
}

export function openStorefrontData(ref: DataSourceRef, locale: Locale): Promise<OpenedStorefront> {
  const view = counters();
  if (view !== undefined) Atomics.add(view, COUNTER.opens, 1);
  const storeId = ref.kind === 'store' ? ref.storeId : 'sample';
  return Promise.resolve({
    data: build(storeId, locale, view),
    close: () => {
      if (view !== undefined) Atomics.add(view, COUNTER.closes, 1);
      return Promise.resolve();
    },
  });
}

const one = (type: string): string => JSON.stringify({ sections: { main: { type, settings: {} } }, order: ['main'] });

/** A small valid theme; `files` replace or add entries. Each template shows one `main` section. */
export function themeFiles(files: ThemeSource = {}): ThemeSource {
  const base: Record<string, string> = {
    'layout/theme.liquid': '<html><head>{{ content_for_header }}</head><body>{{ content_for_layout }}</body></html>',
    'config/settings_schema.json': '[]',
    'config/settings_data.json': '{"current":{}}',
    'locales/ar.json': JSON.stringify({ greet: 'مرحبا {{ name }}', cart: { title: 'السلة' } }),
    'locales/en.json': JSON.stringify({ greet: 'Hello {{ name }}', cart: { title: 'Cart' } }),
    'sections/main.liquid': 'main',
  };
  for (const name of ['index', 'product', 'collection', 'cart', 'page', 'search', '404']) base[`templates/${name}.json`] = one('main');
  return { ...base, ...files };
}

/** A request with sensible defaults; override what the test is about. */
export function renderRequest(files: ThemeSource, overrides: Partial<RenderRequest> = {}): RenderRequest {
  return {
    themeVersionId: `tv_${Math.random().toString(36).slice(2)}`,
    files,
    template: 'index',
    locale: 'en',
    path: '/',
    query: {},
    handle: undefined,
    data: { kind: 'store', storeId: 'fake' },
    head: '<title>t</title>',
    ...overrides,
  };
}

/** A theme whose single `main` section is `body`. */
export function themeWithSection(body: string, extra: ThemeSource = {}): ThemeSource {
  return themeFiles({ 'sections/main.liquid': body, ...extra });
}
