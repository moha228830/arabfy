// What an account may open in a store (spec 3): the sidebar, the phone bar, the home doors and a typed address
// all ask the same question here, so none of them can offer what another refuses. The server stays the judge
// (every call is checked there); this only keeps the panel from showing what it knows will be turned away.
import type { StoreSummary } from '../api/schemas.ts';
import { assertNever } from './never.ts';
import type { Route } from './router.ts';

type Screen = Route['screen'];

/** `owner`: the owner's alone. `any`: every member. Otherwise the one scope the screen reads with. */
/** `never`: a screen no one opens yet (loyalty, until shoppers sign in: spec 18.14). */
export type Need = 'any' | 'owner' | 'never' | `read_${string}`;

export function needOf(screen: Screen): Need {
  switch (screen) {
    case 'stores':
    case 'notFound':
    case 'invite':
    case 'home':
      return 'any';
    case 'stock-history':
      return 'read_inventory';
    case 'products':
    case 'product-new':
    case 'product':
    case 'collections':
    case 'media':
      return 'read_products';
    case 'content':
    case 'type-new':
    case 'type-edit':
    case 'entries':
    case 'entry-new':
    case 'entry':
    case 'submissions':
      return 'read_content';
    // The numbers of the overview, the notices and the list of what is running low are read with the orders.
    case 'orders':
    case 'to-collect':
    case 'order':
    case 'order-sheet':
    case 'low-stock':
    case 'notifications':
      return 'read_orders';
    // The people who bought and the carts they left behind: the customers' own scope (spec 18.6).
    case 'customers':
    case 'customer':
    case 'abandoned':
      return 'read_customers';
    // Reviews, campaigns and offers: the marketing scopes (spec 18.15).
    case 'reviews':
    case 'campaigns':
    case 'offers':
      return 'read_marketing';
    case 'reports':
    case 'report':
      return 'read_reports';
    case 'sales-settings':
    case 'discounts':
    case 'shipping':
    case 'payment':
    case 'apps':
    case 'tax':
    case 'store-settings':
    case 'policies':
    case 'plan':
      return 'read_settings';
    case 'customize':
      return 'read_themes';
    // The visit numbers of the store (spec 18.11).
    case 'traffic':
      return 'read_traffic';
    // Gift cards, loyalty points and affiliates (spec 18.14).
    // Loyalty waits for the shoppers' sign-in (m28): the server refuses to switch it on, so its screen is not shown.
    case 'loyalty':
      return 'never';
    case 'gift-cards':
    case 'affiliates':
    // The pixels' notice, WhatsApp and the confirmation of orders (spec 18.16).
    case 'tracking':
      return 'read_marketing';
    // The store's activity log (spec 18.13).
    case 'activity':
      return 'read_activity';
    case 'security':
      return 'any';
    case 'admin-access':
    case 'staff':
    case 'developers':
      return 'owner';
  }
  return assertNever(screen);
}

export function canOpen(store: Pick<StoreSummary, 'role' | 'scopes' | 'mfaRequired'>, screen: Screen): boolean {
  if (store.mfaRequired === true) return false;
  const need = needOf(screen);
  if (need === 'any') return true;
  if (need === 'never') return false;
  if (need === 'owner') return store.role === 'owner';
  return store.role === 'owner' || store.scopes.includes(need);
}
