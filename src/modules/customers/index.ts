// The customers module's public surface (spec 5.2, 18.6): the use cases of the customer list, one customer, the
// segments and the cash-on-delivery risk, and the pure rules other modules read (a segment's test, for a discount's
// condition). A customer is made by the database when an order is inserted (migration 0080), not by a use case.
// Postgres lives in infra/ and is built in the composition root.
export { createCustomersService } from './application/service.ts';
export type { CustomersService } from './application/service.ts';
export type { CustomersDeps } from './application/context.ts';
export type { CustomersRepository, CustomersTx } from './application/ports.ts';
export type { ListInput } from './application/customers.ts';
export type { SegmentInput } from './application/segments.ts';
export { matchesSegment, parseRules, rulesToJson, sameWord } from './domain/segments.ts';
export type { CustomerFacts, SegmentRules, SegmentRulesJson } from './domain/segments.ts';
export { scoreCodRisk, looksMadeUp, isThinAddress, MEDIUM_FROM, HIGH_FROM } from './domain/risk.ts';
export type { RiskAssessment, RiskFacts, RiskLevel, RiskReason, RiskReasonCode, RiskSubject } from './domain/risk.ts';
export type { CustomerDetail, CustomerPage, CustomerSummary, OrderCustomerView, SegmentView, Consent } from './domain/types.ts';
export type { CustomerPatchInput } from './domain/input.ts';
export type { ConsentTarget, RecordMarketingConsent } from './application/consent-port.ts';
