// Fair use (spec 16): one protection for every store, whatever its plan. The pieces are built
// here once per database and handed to the doors that ask for them:
//   - the shared counter (kernel/fair-use.ts) on Postgres, which also carries the public page's
//     abuse limits (the compat module's error reports and service requests);
//   - the per-store cap on rendered storefront pages, the one number in the settings;
//   - the per-address caps on the heavy routes, below.
import { systemClock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { createSharedCounter, type SharedCounter } from '../kernel/fair-use.ts';
import { createPostgresCounterStore } from '../kernel/fair-use-store.ts';
import type { RouteLimitDeps, RouteLimit } from '../kernel/http/route-limits.ts';
import { setStorefrontHeaders } from '../kernel/http/storefront-headers.ts';
import type { UrlConfig } from '../kernel/http/urls.ts';
import { tooManyRequestsHtml } from '../modules/themes/application/storefront/engine-pages.ts';
import type { StoreAdmission } from '../modules/themes/application/storefront/index.ts';
import { logLine } from './log.ts';

/** Every per-address cap counts in a minute. */
export const IP_WINDOW_MS = 60_000;

const rule = (name: string, methods: readonly string[], path: RegExp, limit: number): RouteLimit => ({ name, methods, path, limit, windowMs: IP_WINDOW_MS });

/**
 * The caps on the store hosts (the stores' listener and the checkout host). Generous: a real shopper is nowhere near
 * them, a script is stopped in its first minute. The checkout's own limits (spec 10.2) are inside the checkout and stay.
 */
export const STOREFRONT_IP_RULES: readonly RouteLimit[] = [
  rule('search', ['GET', 'HEAD'], /^\/search\/?$/u, 60),
  rule('cart', ['POST'], /^\/cart\/(?:add|change|update)$/u, 120),
  rule('checkout', ['POST'], /^\/(?:checkout|c\/[^/]+)$/u, 30),
  rule('tracking', ['GET', 'HEAD', 'POST'], /^\/(?:track|o)\/.+$/u, 60),
  rule('partner', ['GET', 'HEAD'], /^\/partner\/.+$/u, 30),
  rule('form', ['POST'], /^\/(?:contact|newsletter)$/u, 20),
  // The visit beacon (spec 18.11): a flood from one address cannot fill the hits table.
  rule('traffic', ['POST'], /^\/_t\/h$/u, 300),
  // Spec 18.15: the review page of a link, and the unsubscribe link of a campaign.
  rule('review', ['POST'], /^\/r\/.+$/u, 20),
  rule('review_page', ['GET', 'HEAD'], /^\/r\/.+$/u, 60),
  rule('unsubscribe', ['GET', 'HEAD', 'POST'], /^\/u\/.+$/u, 30),
];

/** What a browser over the per-address cap is shown on the store hosts: the engine's notice in its language, with the store hosts' own headers. */
export function storefrontRefusalPage(urls: UrlConfig): NonNullable<RouteLimitDeps['page']> {
  return (language, wait, reply) => {
    setStorefrontHeaders(reply, urls);
    return tooManyRequestsHtml(language, wait);
  };
}

/** The caps on the application server: signing in, registering and recovering an account, and the platform team's own sign-in. */
export const APP_IP_RULES: readonly RouteLimit[] = [
  rule('login', ['POST'], /^\/(?:api\/auth\/(?:login|register|recover)|v1\/admin\/login)$/u, 30),
];

/** A store's cap is counted per second: a longer window would admit its whole allowance as one burst, and the burst is what the other stores wait behind in the render pool. */
const STORE_WINDOW_SECONDS = 1;

export interface FairUse {
  readonly counter: SharedCounter;
  /** Stops the flush timer and writes what is left: before the database closes. */
  stop(): Promise<void>;
}

// disposable-cache: one counter per database object; a second program on another database gets its own, and the counter only batches writes the table already holds
const running = new WeakMap<Pick<Database, 'withStore'>, FairUse>();

/** The one counter of this database's program, started on first use. */
export function fairUseOf(db: Pick<Database, 'withStore'>): FairUse {
  const known = running.get(db);
  if (known !== undefined) return known;
  const counter = createSharedCounter({
    clock: systemClock,
    store: createPostgresCounterStore(db),
    onError: (error) => logLine('fair_use.flush_failed', { error: error instanceof Error ? error.name : 'unknown' }),
  });
  counter.start();
  const made: FairUse = { counter, stop: () => counter.stop() };
  running.set(db, made);
  return made;
}

/** The storefront's per-store cap: `storeRendersPerSecond` requests a second, counted per second; a page the page cache answers is given back. */
export function storeAdmission(counter: Pick<SharedCounter, 'hit' | 'release'>, rendersPerSecond: number): StoreAdmission {
  const perWindow = rendersPerSecond * STORE_WINDOW_SECONDS;
  const windowMs = STORE_WINDOW_SECONDS * 1000;
  return {
    enter: (subdomain) => counter.hit(`store:${subdomain}`, perWindow, windowMs),
    leave: (subdomain) => counter.release(`store:${subdomain}`, windowMs),
  };
}
