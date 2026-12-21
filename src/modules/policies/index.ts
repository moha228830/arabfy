// The policies module's public surface (spec 14): the store's own policy
// templates and the platform's fixed legal pages. Postgres lives in infra/ and
// the routes in http/; both are built in the composition root.
export { createStorePolicies } from './application/service.ts';
export type { PolicyInput, StorePoliciesDeps, StorePoliciesService, StorePolicyView } from './application/service.ts';
export type { PoliciesRepository, PoliciesTransaction, PolicyRecord, StoreDirectory } from './application/ports.ts';

export { STORE_POLICY_KINDS, STORE_POLICY_BODY_MAX, storePolicyPath } from './domain/store-policies.ts';
export type { PolicyLanguage, PolicyProfile, StorePolicyKind, StorePolicyText } from './domain/store-policies.ts';
export { placeholderIn } from './domain/store-policies.ts';
export { LEGAL_KINDS, LEGAL_LANGUAGES } from './domain/legal-types.ts';
export type { LegalKind, LegalLanguage } from './domain/legal-types.ts';
export { legalPath } from './domain/legal-pages.ts';
