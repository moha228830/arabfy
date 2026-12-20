// What the HTTP edge may know of the domain's vocabulary: the kinds, the limit and
// the page builders. The http layer imports application, never domain.
export { STORE_POLICY_BODY_MAX, STORE_POLICY_KINDS, isStorePolicyKind } from '../domain/store-policies.ts';
export type { PolicyLanguage, StorePolicyKind } from '../domain/store-policies.ts';
export { isLegalKind, isLegalLanguage } from '../domain/legal-types.ts';
export type { LegalKind, LegalLanguage } from '../domain/legal-types.ts';
export { legalPageHtml } from '../domain/legal-pages.ts';
