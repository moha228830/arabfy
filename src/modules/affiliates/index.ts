// The affiliates module's public surface (spec 18.14).
export { createAffiliateService, tokenHash } from './application/service.ts';
export type { AffiliateRequest, AffiliateService } from './application/service.ts';
export { commissionOf, standing } from './domain/commission.ts';
export type { CommissionStatus } from './domain/commission.ts';
export type { AffiliateSettings, AffiliateSummary, AffiliateView, PublicStatement, Statement } from './domain/types.ts';
