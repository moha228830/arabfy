// The offers module's public surface (spec 5.2, 18.15). Postgres lives in infra/ and is built in the composition root.
export { createOffersService } from './application/service.ts';
export type { OfferReport, OffersService } from './application/service.ts';
export { createShopperOffers } from './application/shopper.ts';
export type { Accepted, OfferCard, ShopperDeps, ShopperOffers, Visit } from './application/shopper.ts';
export type { LinePricing, Offer, OffersRepository, VersionStats } from './application/ports.ts';
export { MIN_SHOWN, SHOW_WINDOW_MS, PERCENT_MAX } from './domain/offer.ts';
export type { OfferInput, Verdict } from './domain/offer.ts';
