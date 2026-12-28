// The loyalty module's public surface (spec 18.14).
export { createLoyaltyService } from './application/service.ts';
export type { LoyaltyService } from './application/service.ts';
export { pointsEarned, redemption } from './domain/points.ts';
export type { Redemption, RedeemTerms } from './domain/points.ts';
export { DEFAULT_SETTINGS } from './domain/types.ts';
export type { CustomerPoints, LoyaltyEntry, LoyaltySettings, TopBalance } from './domain/types.ts';
