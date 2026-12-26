// The objects a template can read (spec §11.3), as getters on one globals
// object. A getter that needs data returns a memoized promise, so nothing is
// loaded until the template reads it. liquidjs hands `globals` on to every
// `render`ed snippet, which is why the objects live here and not in a scope.
import { cartObject } from './cart-object.ts';
import type { RenderEnv } from './env.ts';
import { keyedArray, keyedObject } from './keyed.ts';
import {
  collectionObject,
  contentList,
  loadCollection,
  loadPage,
  loadProduct,
  paragraphsOf,
  searchObject,
} from './objects.ts';
import type { Obj } from './theme-files.ts';

function memoGetter(globals: Obj, name: string, make: () => unknown): void {
  let made = false;
  let value: unknown;
  Object.defineProperty(globals, name, {
    enumerable: true,
    get: () => {
      if (!made) {
        value = make();
        made = true;
      }
      return value;
    },
  });
}

function baseTemplate(env: RenderEnv): string {
  return env.request.template.split('.')[0] ?? '';
}

/** `collections` as a keyed proxy; as a list too when the theme loops over it. */
function collectionsGetter(env: RenderEnv): () => unknown {
  const keyed = keyedObject((handle) => loadCollection(env, handle));
  if (!env.theme.usesBareCollections) return () => keyed;
  const wrapped = new WeakMap<unknown[], unknown[]>();
  return () =>
    env
      .list('collections', (page) => env.data.collections(page), (view) => collectionObject(env, view))
      .then((items) => {
        const hit = wrapped.get(items);
        if (hit !== undefined) return hit;
        const list = keyedArray(items, (handle) => loadCollection(env, handle));
        env.totals.set(list, env.totals.get(items) ?? items.length);
        wrapped.set(items, list);
        return list;
      });
}

export function buildGlobals(env: RenderEnv): Obj {
  const { request } = env;
  const base = baseTemplate(env);
  const handle = request.handle;
  const globals: Obj = {};

  const plain: Obj = {
    request: { locale: request.locale, path: request.path, host: '', page_type: base },
    routes: {
      root_url: '/',
      cart_url: '/cart',
      search_url: '/search',
      collections_url: '/collections',
      all_products_collection_url: '/collections/all',
    },
    template: { name: request.template },
    settings: env.theme.settings(request.locale),
  };
  Object.assign(globals, plain);

  memoGetter(globals, 'shop', () =>
    env.shop().then((shop) => ({
      name: shop.name,
      currency: shop.currency,
      locale: request.locale,
      locales: [...shop.locales],
      email: shop.email,
      phone: shop.phone,
      whatsapp: shop.whatsapp,
      description: shop.description,
      // The picture saved as the store's logo in its profile (nil when there is none); a theme may offer its own in `settings.logo`.
      logo: shop.logo === undefined ? undefined : { ...shop.logo },
      // The number alone, for a wa.me link: the merchant may have written it with a plus, spaces or dashes.
      whatsapp_digits: (shop.whatsapp ?? '').replace(/\D/gu, ''),
      taxes_included: shop.taxesIncluded,
    })),
  );
  memoGetter(globals, 'cart', () =>
    env.shop().then((shop) => cartObject(request.cart, shop.currency, shop.taxesIncluded)),
  );
  memoGetter(globals, 'product', () => (base === 'product' && handle !== undefined ? loadProduct(env, handle) : undefined));
  memoGetter(globals, 'collection', () => (base === 'collection' && handle !== undefined ? loadCollection(env, handle) : undefined));
  memoGetter(globals, 'page', () => {
    // A policy of the store reads as a page: its title and its text in paragraphs, and its own address.
    if (base === 'page' && request.policyPage !== undefined) {
      const { title, body, url } = request.policyPage;
      return Promise.resolve({ handle: '', title, content: body, paragraphs: paragraphsOf(body), url });
    }
    return base === 'page' && handle !== undefined ? loadPage(env, handle) : undefined;
  });
  memoGetter(globals, 'content', () => keyedObject((type) => contentList(env, type)));
  memoGetter(globals, 'search', () => searchObject(env));
  // `collections` reads the paging in force each time, so a paginate block gets its own page.
  const collections = collectionsGetter(env);
  Object.defineProperty(globals, 'collections', { enumerable: true, get: collections });
  return globals;
}
