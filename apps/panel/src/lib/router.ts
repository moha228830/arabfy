// The panel's addresses, kept in the hash: `/panel/#/stores/<id>/products/<id>`. The server then has one
// page to serve, and no address of the panel can ever shadow one of the merchant page's. An id is plain
// characters only (a UUID, a handle): anything else is not an address of the panel.

import { assertNever } from './never.ts';

export type SoonArea = 'staff';

export type Route =
  | { readonly screen: 'stores' }
  | { readonly screen: 'notFound' }
  | { readonly screen: 'home'; readonly storeId: string }
  | { readonly screen: 'products'; readonly storeId: string }
  | { readonly screen: 'product-new'; readonly storeId: string }
  | { readonly screen: 'product'; readonly storeId: string; readonly productId: string }
  | { readonly screen: 'collections'; readonly storeId: string }
  | { readonly screen: 'content'; readonly storeId: string }
  | { readonly screen: 'type-new'; readonly storeId: string }
  | { readonly screen: 'type-edit'; readonly storeId: string; readonly handle: string }
  | { readonly screen: 'entries'; readonly storeId: string; readonly handle: string }
  | { readonly screen: 'entry-new'; readonly storeId: string; readonly handle: string }
  | { readonly screen: 'entry'; readonly storeId: string; readonly handle: string; readonly entryId: string }
  | { readonly screen: 'submissions'; readonly storeId: string }
  | { readonly screen: 'media'; readonly storeId: string }
  | { readonly screen: 'orders'; readonly storeId: string }
  | { readonly screen: 'to-collect'; readonly storeId: string }
  | { readonly screen: 'order'; readonly storeId: string; readonly orderId: string }
  | { readonly screen: 'order-sheet'; readonly storeId: string; readonly orderId: string }
  | { readonly screen: 'sales-settings'; readonly storeId: string }
  | { readonly screen: 'plan'; readonly storeId: string }
  | { readonly screen: 'policies'; readonly storeId: string }
  | { readonly screen: 'notifications'; readonly storeId: string }
  | { readonly screen: 'admin-access'; readonly storeId: string }
  | { readonly screen: 'soon'; readonly storeId: string; readonly area: SoonArea };

const NOT_FOUND: Route = { screen: 'notFound' };
const ID = /^[A-Za-z0-9_-]{1,64}$/u;
const HANDLE = /^[a-z][a-z0-9_]{0,62}$/u;
/** A content type cannot be named with a leading underscore, so this word never collides with a handle. */
const NEW_TYPE = '_new';

const isSoon = (word: string): word is SoonArea => word === 'staff';

function inStore(storeId: string, rest: readonly string[]): Route {
  const [area, first, second, third, ...more] = rest;
  if (more.length > 0) return NOT_FOUND;
  if (area === undefined) return first === undefined ? { screen: 'home', storeId } : NOT_FOUND;
  if (area === 'products') {
    if (first === undefined) return { screen: 'products', storeId };
    if (second !== undefined) return NOT_FOUND;
    if (first === 'new') return { screen: 'product-new', storeId };
    return ID.test(first) ? { screen: 'product', storeId, productId: first } : NOT_FOUND;
  }
  if (area === 'content') return inContent(storeId, first, second, third);
  if (area === 'orders') return inOrders(storeId, first, second, third);
  if (first !== undefined) return NOT_FOUND;
  if (area === 'collections') return { screen: 'collections', storeId };
  if (area === 'submissions') return { screen: 'submissions', storeId };
  if (area === 'media') return { screen: 'media', storeId };
  if (area === 'settings') return { screen: 'sales-settings', storeId };
  if (area === 'plan' || area === 'policies' || area === 'notifications') return { screen: area, storeId };
  if (area === 'admin-access') return { screen: 'admin-access', storeId };
  return isSoon(area) ? { screen: 'soon', storeId, area } : NOT_FOUND;
}

function inOrders(storeId: string, first: string | undefined, second: string | undefined, third: string | undefined): Route {
  if (third !== undefined) return NOT_FOUND;
  if (first === undefined) return { screen: 'orders', storeId };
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
  const path = hash.replace(/^#/u, '').replace(/\/+$/u, '');
  if (path === '' ) return { screen: 'stores' };
  const parts = path.replace(/^\//u, '').split('/');
  const [head, storeId, ...rest] = parts;
  if (head !== 'stores' || storeId === undefined || !ID.test(storeId)) return NOT_FOUND;
  return inStore(storeId, rest);
}

export function hashOf(route: Route): string {
  switch (route.screen) {
    case 'stores':
    case 'notFound':
      return '#/';
    case 'home':
      return `#/stores/${route.storeId}`;
    case 'products':
      return `#/stores/${route.storeId}/products`;
    case 'product-new':
      return `#/stores/${route.storeId}/products/new`;
    case 'product':
      return `#/stores/${route.storeId}/products/${route.productId}`;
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
      return `#/stores/${route.storeId}/orders`;
    case 'to-collect':
      return `#/stores/${route.storeId}/orders/to-collect`;
    case 'order':
      return `#/stores/${route.storeId}/orders/${route.orderId}`;
    case 'order-sheet':
      return `#/stores/${route.storeId}/orders/${route.orderId}/sheet`;
    case 'sales-settings':
      return `#/stores/${route.storeId}/settings`;
    case 'plan':
    case 'policies':
    case 'notifications':
    case 'admin-access':
      return `#/stores/${route.storeId}/${route.screen}`;
    case 'soon':
      return `#/stores/${route.storeId}/${route.area}`;
  }
  return assertNever(route);
}
