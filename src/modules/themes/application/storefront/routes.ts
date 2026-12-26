// Which page a path is (spec 11.3, 11.7, docs/spec/theme-liquid.md decision 7):
// the template to render, the handle it names, and the only query parameters a
// theme may see (`q` and `page`). Pure. Anything that is not a known route is
// the `404` template; a handle that does not exist is found out later, with the
// data, and becomes a 404 then.

export type HandleSubject = 'product' | 'collection' | 'page';

export interface MatchedRoute {
  /** A template name from the theme's templates/ folder. */
  readonly template: string;
  readonly handle: string | undefined;
  /** What the handle names, so the head and the existence check know where to look. */
  readonly subject: HandleSubject | undefined;
  /** The clean path: a trailing slash dropped. For a 404, the path as asked. */
  readonly path: string;
  /** The kind of store policy this path is (`/policies/return`...): drawn as a page of the theme, its text from the policies module. */
  readonly policy?: string | undefined;
  /** Allowed parameters only, cleaned, keys in sorted order. */
  readonly query: Readonly<Record<string, string>>;
}

const HANDLE_MAX = 255;
const SEARCH_MAX = 200;
const PAGE_MAX = 100_000;
const PATH_MAX = 255;

const FIXED: ReadonlyMap<string, string> = new Map([
  ['/', 'index'],
  ['/cart', 'cart'],
  ['/search', 'search'],
  ['/collections', 'list-collections'],
]);

/** `/policies/<kind>`: the three policies every store has (spec 14). */
const POLICY_PATH = /^\/policies\/(return|privacy|contact)$/u;

/** `/collections/<collection>/products/<product>`: what the `within` filter writes for a product seen from a collection. */
const WITHIN_COLLECTION = /^\/collections\/([^/]+)\/products\/([^/]+)$/u;

const HANDLE_ROUTES: readonly { readonly prefix: string; readonly template: HandleSubject; readonly subject: HandleSubject }[] = [
  { prefix: '/products/', template: 'product', subject: 'product' },
  { prefix: '/collections/', template: 'collection', subject: 'collection' },
  { prefix: '/pages/', template: 'page', subject: 'page' },
];

/** A handle from the address: one segment, decoded, no control characters, no separator. */
function decodeHandle(segment: string): string | undefined {
  if (segment === '' || segment.includes('/')) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return undefined;
  }
  if (decoded === '' || decoded.length > HANDLE_MAX) return undefined;
  for (const char of decoded) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || char === '/' || char === '\\') return undefined;
  }
  return decoded;
}

/** The forms the door takes; `form=<kind>&sent=1` is how it sends a shopper back after accepting one (content/http/storefront-form-routes.ts). */
const SENT_FORMS: readonly string[] = ['contact', 'newsletter'];

/** A collection filter (spec 18.5): `filter.<key>` for a value, `filter.<key>.min` and `.max` for a range; the key is a custom field's. */
const FILTER_NAME = /^filter\.[a-z][a-z0-9_]{0,39}(?:\.(?:min|max))?$/u;
const FILTER_VALUE_MAX = 100;
const FILTERS_MAX = 8;

/** `q`, `page`, the `filter.*` choices and the pair `form` and `sent`, cleaned; a bad value is dropped, not an error. */
export function cleanQuery(search: string): Readonly<Record<string, string>> {
  const params = new URLSearchParams(search);
  const query: Record<string, string> = {};
  const page = params.get('page');
  if (page !== null && /^[0-9]{1,6}$/u.test(page)) {
    const n = Number(page);
    if (n >= 1 && n <= PAGE_MAX) query['page'] = String(n);
  }
  const q = params.get('q')?.trim();
  if (q !== undefined && q !== '') query['q'] = q.slice(0, SEARCH_MAX);
  let filters = 0;
  for (const [name, value] of params) {
    if (filters >= FILTERS_MAX) break;
    const clean = value.trim();
    if (!FILTER_NAME.test(name) || clean === '' || clean.length > FILTER_VALUE_MAX || Object.hasOwn(query, name)) continue;
    query[name] = clean;
    filters += 1;
  }
  const form = params.get('form');
  if (form !== null && params.get('sent') === '1' && SENT_FORMS.includes(form)) {
    query['form'] = form;
    query['sent'] = '1';
  }
  return query;
}

function notFound(path: string, query: Readonly<Record<string, string>>): MatchedRoute {
  return { template: '404', handle: undefined, subject: undefined, path: path.slice(0, PATH_MAX), query };
}

export function matchRoute(rawPath: string, search: string): MatchedRoute {
  const query = cleanQuery(search);
  const path = rawPath.length > 1 && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;

  const fixed = FIXED.get(path);
  if (fixed !== undefined) return { template: fixed, handle: undefined, subject: undefined, path, query };

  // The product seen from a collection is the product: its clean path is its own, the canonical address and the one to share.
  const within = WITHIN_COLLECTION.exec(path);
  if (within !== null) {
    const collection = decodeHandle(within[1] ?? '');
    const product = decodeHandle(within[2] ?? '');
    if (collection === undefined || product === undefined) return notFound(path, query);
    return { template: 'product', handle: product, subject: 'product', path: `/products/${encodeURIComponent(product)}`, query };
  }

  const policy = POLICY_PATH.exec(path);
  if (policy !== null) return { template: 'page', handle: undefined, subject: undefined, policy: policy[1], path, query };

  for (const route of HANDLE_ROUTES) {
    if (!path.startsWith(route.prefix)) continue;
    const handle = decodeHandle(path.slice(route.prefix.length));
    if (handle === undefined) return notFound(path, query);
    return { template: route.template, handle, subject: route.subject, path, query };
  }
  return notFound(path, query);
}
