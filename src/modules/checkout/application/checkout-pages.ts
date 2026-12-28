// The use cases of the shopper's checkout pages (spec 10.2, 10.4), wired to one session repository, one store
// directory, one clock and the two things orders gives them: placing an order and tracking one. The routes of
// the store host (the form that starts a session) and of the checkout host (the page, the submit, the tracking)
// call these and nothing else.
import { randomBytes } from 'node:crypto';
import { systemClock } from '../../../kernel/clock.ts';
import { newId } from '../../../kernel/ids.ts';
import type { CheckoutDeps } from './context.ts';
import type { OrdersService } from '../../orders/index.ts';
import type { Selection } from './quote-preview.ts';
import { openCheckout, placeFromSession, startCheckout, sweepSessions, type CheckoutView, type PlacedPage, type PlaceRequest } from './sessions.ts';
import type { SessionRepository } from './session-ports.ts';
import { styleOf } from './page-style.ts';
import { NO_VERIFIED_SHOPPER, type CodeAttempts, type VerifiedShopper } from './tenders.ts';
import type { PageStyle } from '../domain/page-style.ts';
import { shopOf, trackPage, type TrackedPage, type TrackingContext, type TrackingQuery } from './tracking.ts';

export interface CheckoutPagesDeps extends Omit<CheckoutDeps, 'repository'> {
  readonly sessions: SessionRepository;
  readonly orders: Pick<OrdersService, 'placeOrder' | 'trackOrder'>;
  readonly shoppers?: VerifiedShopper;
  readonly codeAttempts?: CodeAttempts;
}

export interface CheckoutPages {
  /** The store host's form: a session for the cart, or undefined when there is nothing to check out. */
  start(input: { readonly subdomain: string; readonly cartToken: string | undefined }): Promise<{ readonly token: string } | undefined>;
  open(token: string, selection?: Selection): Promise<CheckoutView>;
  place(request: PlaceRequest): Promise<PlacedPage>;
  track(input: { readonly subdomain: string; readonly ip: string; readonly query: TrackingQuery }): Promise<TrackedPage>;
  shop(subdomain: string): Promise<{ readonly nameAr: string; readonly nameEn: string }>;
  /** The accent colour and font the store's published theme lends the pages. */
  style(subdomain: string): Promise<PageStyle>;
  /** Deletes the sessions that ended. Unscheduled: the worker will call it. */
  sweepSessions(): Promise<number>;
}

export function createCheckoutPages(deps: CheckoutPagesDeps): CheckoutPages {
  const ctx: TrackingContext = {
    clock: deps.clock ?? systemClock,
    newId: deps.newId ?? newId,
    random: deps.random ?? randomBytes,
    sessions: deps.sessions,
    stores: deps.stores,
    placeOrder: deps.orders.placeOrder,
    trackOrder: deps.orders.trackOrder,
    shoppers: deps.shoppers ?? NO_VERIFIED_SHOPPER,
    codeAttempts: deps.codeAttempts,
  };
  return {
    start: (input) => startCheckout(ctx, input),
    open: (token, selection) => openCheckout(ctx, token, selection),
    place: (request) => placeFromSession(ctx, request),
    track: (input) => trackPage(ctx, input),
    shop: (subdomain) => shopOf(ctx, subdomain),
    style: (subdomain) => styleOf(ctx, subdomain),
    sweepSessions: () => sweepSessions(ctx),
  };
}
