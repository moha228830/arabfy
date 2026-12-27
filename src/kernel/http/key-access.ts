// What an API key may never reach, whatever scopes it holds (spec 18.12, KEY-4). The areas that decide who else gets in or
// where money goes are the owner's alone: the team, payment settings and the apps (their gateway keys), the API keys and
// webhooks themselves, closing or pausing the store, its address and its plan. A key answers 403 on them.
import { KEY_SCOPES } from '../permissions.ts';
import type { DeclaredRoute } from './routes.ts';

/** Closed to keys for every method. */
const CLOSED_AREAS = /^\/v1\/stores\/:storeId\/(?:staff|members|invites|apps|payment-methods|plan|api-keys|webhooks|audit)(?:\/|$)/u;
/** Closed to keys for writing only: the manual payment instructions and the checkout's settings decide where money goes. */
const CLOSED_WRITES = /^\/v1\/stores\/:storeId\/(?:sales\/settings|checkout-settings)$/u;

export function keyMayCall(route: Pick<DeclaredRoute, 'method' | 'path' | 'access'>): boolean {
  if (route.access.kind !== 'store' || !KEY_SCOPES.has(route.access.scope)) return false;
  if (CLOSED_AREAS.test(route.path)) return false;
  return !(route.method !== 'GET' && CLOSED_WRITES.test(route.path));
}
