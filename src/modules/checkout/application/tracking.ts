// What the tracking page needs (spec 10.4): the order's state, lines and zone by its link or by its number and
// phone, and what the merchant wrote for a manual payment. Orders answers the lookup and its rate limit; the
// shop's facts are read here, and the zone is the one the order was placed with. The address is never part of the answer.
import { AppError } from '../../../kernel/errors.ts';
import { showsInstructions, type TrackingView } from '../../orders/index.ts';
import type { SessionsContext } from './sessions.ts';

export interface TrackedPage {
  readonly subdomain: string;
  readonly shop: { readonly nameAr: string; readonly nameEn: string };
  readonly view: TrackingView;
  readonly zone: { readonly nameAr: string; readonly nameEn: string } | undefined;
  /** For a manual payment not yet collected: what the merchant wrote, in each language (the page shows the shopper's, else the other). */
  readonly paymentInstructions: { readonly ar: string; readonly en: string } | undefined;
}

export type TrackingQuery = { readonly token: string } | { readonly number: number; readonly phone: string };

export interface TrackingContext extends SessionsContext {
  readonly trackOrder: (input: { readonly storeId: string; readonly ip: string; readonly query: TrackingQuery }) => Promise<TrackingView>;
}

async function storeOf(ctx: TrackingContext, subdomain: string): Promise<string> {
  const store = await ctx.stores.resolve(subdomain);
  if (store === undefined || store.status === 'deleted') throw new AppError('not_found', 'store.not_found');
  return store.id;
}

/** The shop's name for the lookup form; `not_found` for an address that names no store. */
export async function shopOf(ctx: TrackingContext, subdomain: string): Promise<{ readonly nameAr: string; readonly nameEn: string }> {
  const storeId = await storeOf(ctx, subdomain);
  const facts = await ctx.sessions.inStore(storeId, (tx) => tx.shopFacts());
  return { nameAr: facts.nameAr, nameEn: facts.nameEn };
}

export async function trackPage(ctx: TrackingContext, input: { readonly subdomain: string; readonly ip: string; readonly query: TrackingQuery }): Promise<TrackedPage> {
  const storeId = await storeOf(ctx, input.subdomain);
  const view = await ctx.trackOrder({ storeId, ip: input.ip, query: input.query });
  const facts = await ctx.sessions.inStore(storeId, (tx) => tx.shopFacts());
  // The zone is the one the order was placed with: renaming or removing it later changes nothing here (ORD-27).
  const zone = view.zoneName.ar === '' && view.zoneName.en === '' ? undefined : view.zoneName;
  return {
    subdomain: input.subdomain,
    shop: { nameAr: facts.nameAr, nameEn: facts.nameEn },
    view,
    zone: zone === undefined ? undefined : { nameAr: zone.ar, nameEn: zone.en },
    paymentInstructions:
      showsInstructions(view.paymentMethod) && view.paymentStatus === 'pending' && (facts.manualInstructionsAr.trim() !== '' || facts.manualInstructionsEn.trim() !== '') ? { ar: facts.manualInstructionsAr, en: facts.manualInstructionsEn } : undefined,
  };
}
