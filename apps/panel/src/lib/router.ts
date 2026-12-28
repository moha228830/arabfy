// The panel's addresses, kept in the hash: `/panel/#/stores/<id>/products/<id>`. The server then has one
// page to serve, and no address of the panel can ever shadow one of the merchant page's. An id is plain
// characters only (a UUID, a handle): anything else is not an address of the panel.

import { REPORT_KINDS, type ReportKind } from '../screens/report-list.ts';
import { assertNever } from './never.ts';

/** What the cards of the home open the orders list showing: the ones waiting, the late ones, the ones whose cash was collected. */
export const ORDER_PRESETS = ['pending', 'late', 'collected'] as const;
export type OrderPreset = (typeof ORDER_PRESETS)[number];

export type CustomizeConfirm = 'publish' | 'discard';

export type Route =
  | { readonly screen: 'stores' }
  | { readonly screen: 'notFound' }
  | { readonly screen: 'home'; readonly storeId: string }
  | { readonly screen: 'products'; readonly storeId: string }
  | { readonly screen: 'product-new'; readonly storeId: string }
  | { readonly screen: 'product'; readonly storeId: string; readonly productId: string }
  | { readonly screen: 'stock-history'; readonly storeId: string; readonly productId: string; readonly variantId: string }
  | { readonly screen: 'collections'; readonly storeId: string }
  | { readonly screen: 'content'; readonly storeId: string }
  | { readonly screen: 'type-new'; readonly storeId: string }
  | { readonly screen: 'type-edit'; readonly storeId: string; readonly handle: string }
  | { readonly screen: 'entries'; readonly storeId: string; readonly handle: string }
  | { readonly screen: 'entry-new'; readonly storeId: string; readonly handle: string }
  | { readonly screen: 'entry'; readonly storeId: string; readonly handle: string; readonly entryId: string }
  | { readonly screen: 'submissions'; readonly storeId: string }
  | { readonly screen: 'media'; readonly storeId: string }
  | { readonly screen: 'orders'; readonly storeId: string; readonly preset?: OrderPreset }
  | { readonly screen: 'to-collect'; readonly storeId: string }
  | { readonly screen: 'order'; readonly storeId: string; readonly orderId: string }
  | { readonly screen: 'order-sheet'; readonly storeId: string; readonly orderId: string }
  | { readonly screen: 'sales-settings'; readonly storeId: string }
  | { readonly screen: 'customers'; readonly storeId: string }
  | { readonly screen: 'customer'; readonly storeId: string; readonly customerId: string }
  | { readonly screen: 'abandoned'; readonly storeId: string }
  | { readonly screen: 'gift-cards'; readonly storeId: string }
  | { readonly screen: 'loyalty'; readonly storeId: string }
  | { readonly screen: 'affiliates'; readonly storeId: string }
  | { readonly screen: 'reviews'; readonly storeId: string }
  | { readonly screen: 'campaigns'; readonly storeId: string }
  | { readonly screen: 'offers'; readonly storeId: string }
  | { readonly screen: 'discounts'; readonly storeId: string }
  | { readonly screen: 'shipping'; readonly storeId: string }
  | { readonly screen: 'payment'; readonly storeId: string }
  | { readonly screen: 'apps'; readonly storeId: string }
  | { readonly screen: 'tax'; readonly storeId: string }
  | { readonly screen: 'tracking'; readonly storeId: string }
  | { readonly screen: 'reports'; readonly storeId: string }
  | { readonly screen: 'report'; readonly storeId: string; readonly kind: ReportKind }
  | { readonly screen: 'traffic'; readonly storeId: string }
  | { readonly screen: 'store-settings'; readonly storeId: string }
  | { readonly screen: 'low-stock'; readonly storeId: string }
  | { readonly screen: 'plan'; readonly storeId: string }
  | { readonly screen: 'policies'; readonly storeId: string }
  | { readonly screen: 'notifications'; readonly storeId: string }
  | { readonly screen: 'admin-access'; readonly storeId: string }
  | { readonly screen: 'staff'; readonly storeId: string }
  | { readonly screen: 'developers'; readonly storeId: string }
  | { readonly screen: 'activity'; readonly storeId: string }
  /** The signed-in account's own settings (two-step sign-in): outside every store. */
  | { readonly screen: 'security' }
  /** `confirm`: the preview bar's «نشر» or «تجاهل» arrived here, and the screen opens that question (never acts by itself). */
  | { readonly screen: 'customize'; readonly storeId: string; readonly confirm?: CustomizeConfirm }
  /** The address a staff invitation mail links to: outside every store, since the person is not in one yet. */
  | { readonly screen: 'invite'; readonly token: string };

const NOT_FOUND: Route = { screen: 'notFound' };
const ID = /^[A-Za-z0-9_-]{1,64}$/u;
const HANDLE = /^[a-z][a-z0-9_]{0,62}$/u;
/** A content type cannot be named with a leading underscore, so this word never collides with a handle. */
const NEW_TYPE = '_new';

function inStore(storeId: string, rest: readonly string[], query: URLSearchParams): Route {
  const [area, first, second, third, ...more] = rest;
  if (more.length > 0) return NOT_FOUND;
  if (area === undefined) return first === undefined ? { screen: 'home', storeId } : NOT_FOUND;
  if (area === 'products') {
    if (first === undefined) return { screen: 'products', storeId };
    if (second !== undefined) return second === 'stock' && third !== undefined && ID.test(first) && ID.test(third) ? { screen: 'stock-history', storeId, productId: first, variantId: third } : NOT_FOUND;
    if (first === 'new') return { screen: 'product-new', storeId };
    return ID.test(first) ? { screen: 'product', storeId, productId: first } : NOT_FOUND;
  }
  if (area === 'content') return inContent(storeId, first, second, third);
  if (area === 'orders') return inOrders(storeId, first, second, third, query);
  if (area === 'reports') {
    if (second !== undefined || third !== undefined) return NOT_FOUND;
    if (first === undefined) return { screen: 'reports', storeId };
    const kind = REPORT_KINDS.find((k) => k === first);
    return kind === undefined ? NOT_FOUND : { screen: 'report', storeId, kind };
  }
  if (area === 'customers') {
    if (second !== undefined || third !== undefined) return NOT_FOUND;
    if (first === undefined) return { screen: 'customers', storeId };
    return ID.test(first) ? { screen: 'customer', storeId, customerId: first } : NOT_FOUND;
  }
  if (first !== undefined) return NOT_FOUND;
  if (area === 'collections') return { screen: 'collections', storeId };
  if (area === 'reviews' || area === 'campaigns' || area === 'offers') return { screen: area, storeId };
  if (area === 'submissions') return { screen: 'submissions', storeId };
  if (area === 'media') return { screen: 'media', storeId };
  if (area === 'settings') return { screen: 'sales-settings', storeId };
  if (area === 'general') return { screen: 'store-settings', storeId };
  if (area === 'low-stock') return { screen: 'low-stock', storeId };
  if (area === 'plan' || area === 'policies' || area === 'notifications') return { screen: area, storeId };
  if (area === 'discounts' || area === 'shipping' || area === 'payment' || area === 'apps' || area === 'tax') return { screen: area, storeId };
  if (area === 'abandoned') return { screen: 'abandoned', storeId };
  if (area === 'tracking') return { screen: 'tracking', storeId };
  if (area === 'traffic') return { screen: 'traffic', storeId };
  if (area === 'gift-cards' || area === 'loyalty' || area === 'affiliates') return { screen: area, storeId };
  if (area === 'activity') return { screen: 'activity', storeId };
  if (area === 'admin-access') return { screen: 'admin-access', storeId };
  if (area === 'customize') {
    const confirm = ['publish', 'discard'].find((word): word is CustomizeConfirm => word === query.get('confirm'));
    return confirm === undefined ? { screen: 'customize', storeId } : { screen: 'customize', storeId, confirm };
  }
  if (area === 'developers') return { screen: 'developers', storeId };
  return area === 'staff' ? { screen: 'staff', storeId } : NOT_FOUND;
}

function presetOf(query: URLSearchParams): OrderPreset | undefined {
  return ORDER_PRESETS.find((p) => p === query.get('show'));
}

function inOrders(storeId: string, first: string | undefined, second: string | undefined, third: string | undefined, query: URLSearchParams): Route {
  if (third !== undefined) return NOT_FOUND;
  if (first === undefined) {
    const preset = presetOf(query);
    return preset === undefined ? { screen: 'orders', storeId } : { screen: 'orders', storeId, preset };
  }
  if (first === 'to-collect') return second === undefined ? { screen: 'to-collect', storeId } : NOT_FOUND;
  if (!ID.test(first)) return NOT_FOUND;
  if (second === undefined) return { screen: 'order', storeId, orderId: first };
  return second === 'sheet' ? { screen: 'order-sheet', storeId, orderId: first } : NOT_FOUND;
}

function inContent(storeId: string, first: string | undefined, second: string | undefined, third: string | undefined): Route {
  if (first === undefined) return { screen: 'content', storeId };
  if (first === NEW_TYPE) return second === undefined ? { screen: 'type-new', storeId } : NOT_FOUND;
  if (!HANDLE.test(first)) return NOT_FOUND;
  const handle = first;
  if (second === undefined) return { screen: 'entries', storeId, handle };
  if (second === 'edit') return third === undefined ? { screen: 'type-edit', storeId, handle } : NOT_FOUND;
  if (second !== 'entries' || third === undefined) return NOT_FOUND;
  return third === 'new' ? { screen: 'entry-new', storeId, handle } : ID.test(third) ? { screen: 'entry', storeId, handle, entryId: third } : NOT_FOUND;
}

export function parseHash(hash: string): Route {
  // A query is only the orders list's preset and the customizer's confirm word; the path in front of it is the address.
  const [address = '', queryText = ''] = hash.replace(/^#/u, '').split('?', 2);
  const path = address.replace(/\/+$/u, '');
  if (path === '' ) return { screen: 'stores' };
  if (path === '/account/security') return { screen: 'security' };
  const parts = path.replace(/^\//u, '').split('/');
  const [head, storeId, ...rest] = parts;
  if (head === 'invite') return storeId !== undefined && rest.length === 0 && ID.test(storeId) ? { screen: 'invite', token: storeId } : NOT_FOUND;
  if (head !== 'stores' || storeId === undefined || !ID.test(storeId)) return NOT_FOUND;
  return inStore(storeId, rest, new URLSearchParams(queryText));
}

export function hashOf(route: Route): string {
  switch (route.screen) {
    case 'stores':
    case 'notFound':
      return '#/';
    case 'security':
      return '#/account/security';
    case 'activity':
      return `#/stores/${route.storeId}/activity`;
    case 'home':
      return `#/stores/${route.storeId}`;
    case 'products':
      return `#/stores/${route.storeId}/products`;
    case 'product-new':
      return `#/stores/${route.storeId}/products/new`;
    case 'product':
      return `#/stores/${route.storeId}/products/${route.productId}`;
    case 'stock-history':
      return `#/stores/${route.storeId}/products/${route.productId}/stock/${route.variantId}`;
    case 'collections':
      return `#/stores/${route.storeId}/collections`;
    case 'content':
      return `#/stores/${route.storeId}/content`;
    case 'type-new':
      return `#/stores/${route.storeId}/content/${NEW_TYPE}`;
    case 'type-edit':
      return `#/stores/${route.storeId}/content/${route.handle}/edit`;
    case 'entries':
      return `#/stores/${route.storeId}/content/${route.handle}`;
    case 'entry-new':
      return `#/stores/${route.storeId}/content/${route.handle}/entries/new`;
    case 'entry':
      return `#/stores/${route.storeId}/content/${route.handle}/entries/${route.entryId}`;
    case 'submissions':
      return `#/stores/${route.storeId}/submissions`;
    case 'media':
      return `#/stores/${route.storeId}/media`;
    case 'orders':
      return `#/stores/${route.storeId}/orders${route.preset === undefined ? '' : `?show=${route.preset}`}`;
    case 'to-collect':
      return `#/stores/${route.storeId}/orders/to-collect`;
    case 'order':
      return `#/stores/${route.storeId}/orders/${route.orderId}`;
    case 'order-sheet':
      return `#/stores/${route.storeId}/orders/${route.orderId}/sheet`;
    case 'reports':
      return `#/stores/${route.storeId}/reports`;
    case 'report':
      return `#/stores/${route.storeId}/reports/${route.kind}`;
    case 'customers':
      return `#/stores/${route.storeId}/customers`;
    case 'customer':
      return `#/stores/${route.storeId}/customers/${route.customerId}`;
    case 'abandoned':
      return `#/stores/${route.storeId}/abandoned`;
    case 'reviews':
    case 'campaigns':
    case 'offers':
      return `#/stores/${route.storeId}/${route.screen}`;
    case 'sales-settings':
      return `#/stores/${route.storeId}/settings`;
    case 'store-settings':
      return `#/stores/${route.storeId}/general`;
    case 'low-stock':
      return `#/stores/${route.storeId}/low-stock`;
    case 'plan':
    case 'policies':
    case 'notifications':
    case 'discounts':
    case 'shipping':
    case 'payment':
    case 'apps':
    case 'tax':
    case 'traffic':
    case 'gift-cards':
    case 'loyalty':
    case 'affiliates':
    case 'tracking':
    case 'admin-access':
    case 'customize':
      return `#/stores/${route.storeId}/${route.screen}`;
    case 'staff':
      return `#/stores/${route.storeId}/staff`;
    case 'developers':
      return `#/stores/${route.storeId}/developers`;
    case 'invite':
      return `#/invite/${route.token}`;
  }
  return assertNever(route);
}
