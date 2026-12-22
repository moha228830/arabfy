// StorefrontData views as the plain values a template reads (docs/spec/
// theme-liquid.md). Money is an integer in minor units. Nothing here has a
// method or a prototype worth reading; the only lazy parts are accessors that
// return a memoized promise, so an unread field costs no load.
import type {
  CollectionView,
  ContentEntryView,
  FieldValue,
  ImageView,
  MoneyView,
  PageView,
  ProductView,
  VariantView,
} from '../../domain/storefront-data.ts';
import type { RenderEnv } from './env.ts';
import type { Obj } from './theme-files.ts';

const money = (value: MoneyView): number => Number(value.amount);

export function imageObject(image: ImageView): Obj {
  return { src: image.src, alt: image.alt, width: image.width, height: image.height };
}

function variantObject(variant: VariantView): Obj {
  return {
    id: variant.id,
    title: variant.title,
    options: [...variant.options],
    price: money(variant.price),
    compare_at_price: variant.compareAtPrice === undefined ? undefined : money(variant.compareAtPrice),
    sku: variant.sku,
    available: variant.available,
  };
}

/** A read-only accessor that runs `load` on each read (the load itself is memoized). */
function lazy(target: Obj, name: string, load: () => unknown): void {
  Object.defineProperty(target, name, { enumerable: true, get: load });
}

function lazyRecord(keys: readonly string[], load: () => Promise<Obj | undefined>): Obj {
  const record: Obj = {};
  for (const key of keys) lazy(record, key, () => load().then((loaded) => loaded?.[key]));
  return record;
}

const PRODUCT_KEYS = [
  'id', 'handle', 'title', 'description', 'url', 'images', 'featured_image', 'options', 'variants',
  'selected_or_first_available_variant', 'available', 'price', 'price_min', 'price_max', 'compare_at_price', 'suggested', 'fields',
] as const;
const COLLECTION_KEYS = ['id', 'handle', 'title', 'description', 'url', 'image', 'products', 'products_count', 'suggested', 'fields'] as const;

function fieldObject(env: RenderEnv, fields: Readonly<Record<string, FieldValue>>): Obj {
  const out: Obj = {};
  for (const [name, value] of Object.entries(fields)) out[name] = fieldValue(env, value);
  return out;
}

function isList(value: object): value is readonly FieldValue[] {
  return Array.isArray(value);
}

function fieldValue(env: RenderEnv, value: FieldValue): unknown {
  if (typeof value !== 'object') return value;
  if (isList(value)) return value.map((item) => fieldValue(env, item));
  if ('kind' in value) {
    if (value.kind === 'product') return lazyRecord(PRODUCT_KEYS, () => loadProduct(env, value.handle));
    if (value.kind === 'collection') return lazyRecord(COLLECTION_KEYS, () => loadCollection(env, value.handle));
    return { type: value.type, id: value.id };
  }
  if ('src' in value) return imageObject(value);
  return money(value);
}

export function productObject(env: RenderEnv, view: ProductView): Obj {
  const variants = view.variants.map(variantObject);
  const cheapest = view.variants
    .filter((v) => v.compareAtPrice !== undefined)
    .toSorted((a, b) => money(a.price) - money(b.price))[0];
  const firstAvailable = view.variants.findIndex((v) => v.available);
  return {
    id: view.id,
    handle: view.handle,
    title: env.titleOf(view.title, view.suggested),
    suggested: view.suggested === true,
    description: view.description,
    url: `/products/${encodeURIComponent(view.handle)}`,
    images: view.images.map(imageObject),
    featured_image: view.images[0] === undefined ? undefined : imageObject(view.images[0]),
    options: [...view.options],
    variants,
    selected_or_first_available_variant: variants[Math.max(firstAvailable, 0)],
    available: view.available,
    price: money(view.priceMin),
    price_min: money(view.priceMin),
    price_max: money(view.priceMax),
    compare_at_price: cheapest?.compareAtPrice === undefined ? undefined : money(cheapest.compareAtPrice),
    fields: fieldObject(env, view.fields),
  };
}

export function collectionObject(env: RenderEnv, view: CollectionView): Obj {
  const object: Obj = {
    id: view.id,
    handle: view.handle,
    title: env.titleOf(view.title, view.suggested),
    suggested: view.suggested === true,
    description: view.description,
    url: `/collections/${encodeURIComponent(view.handle)}`,
    image: view.image === undefined ? undefined : imageObject(view.image),
    products_count: view.productCount,
    fields: fieldObject(env, view.fields),
  };
  lazy(object, 'products', () =>
    env.list(`col:${view.handle}`, (page) => env.data.collectionProducts(view.handle, page), (p) => productObject(env, p)),
  );
  return object;
}

/** `/collections/all`: every published product, which is not a stored collection. */
function allProductsObject(env: RenderEnv): Obj {
  const products = (): Promise<unknown[]> => env.list('all', (page) => env.data.allProducts(page), (p) => productObject(env, p));
  const object: Obj = { id: 'all', handle: 'all', title: env.request.locale === 'ar' ? 'كل المنتجات' : 'All products', description: '', url: '/collections/all', image: undefined, fields: {} };
  lazy(object, 'products', products);
  lazy(object, 'products_count', () => products().then((list) => env.totals.get(list) ?? list.length));
  return object;
}

export function entryObject(env: RenderEnv, entry: ContentEntryView): Obj {
  return { ...fieldObject(env, entry.fields), id: entry.id };
}

/** A plain-text body as its paragraphs: blocks separated by a blank line, the empty ones dropped. */
export function paragraphsOf(body: string): string[] {
  return body.split(/(?:\r?\n[ \t]*){2,}/u).map((block) => block.trim()).filter((block) => block !== '');
}

export function pageObject(env: RenderEnv, view: PageView): Obj {
  return { handle: view.handle, title: env.titleOf(view.title, view.suggested), suggested: view.suggested === true, content: view.body, paragraphs: paragraphsOf(view.body), url: `/pages/${encodeURIComponent(view.handle)}` };
}

export function loadProduct(env: RenderEnv, handle: string): Promise<Obj | undefined> {
  return env.objects.get(`product:${handle}`, async () => {
    const view = await env.data.product(handle);
    return view === undefined ? undefined : productObject(env, view);
  });
}

export function loadCollection(env: RenderEnv, handle: string): Promise<Obj | undefined> {
  if (handle === 'all') return Promise.resolve(allProductsObject(env));
  return env.objects.get(`collection:${handle}`, async () => {
    const view = await env.data.collection(handle);
    return view === undefined ? undefined : collectionObject(env, view);
  });
}

export function loadPage(env: RenderEnv, handle: string): Promise<Obj | undefined> {
  return env.objects.get(`page:${handle}`, async () => {
    const view = await env.data.page(handle);
    return view === undefined ? undefined : pageObject(env, view);
  });
}

export function contentList(env: RenderEnv, type: string): Promise<unknown[]> {
  return env.list(`content:${type}`, (page) => env.data.contentEntries(type, page), (e) => entryObject(env, e));
}

export function searchObject(env: RenderEnv): Obj {
  const terms = env.request.query.q ?? '';
  const results = (): Promise<unknown[]> =>
    terms === '' ? Promise.resolve([]) : env.list(`search:${terms}`, (page) => env.data.search(terms, page), (p) => productObject(env, p));
  const object: Obj = { terms };
  lazy(object, 'results', results);
  lazy(object, 'results_count', () => results().then((list) => env.totals.get(list) ?? list.length));
  return object;
}
