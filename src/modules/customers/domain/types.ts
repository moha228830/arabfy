// The shapes the customers module speaks in. Money is a string of minor units on the wire (it can outgrow a JSON
// number); dates are Date inside and ISO text on the wire.
import type { RiskAssessment } from './risk.ts';
import type { SegmentRulesJson } from './segments.ts';

export type Consent = 'unknown' | 'yes' | 'no';
export const CONSENT_SOURCES = ['merchant', 'checkout', 'import'] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

/** What a customer is, as the list shows it. The counts and the money are read from the orders. */
export interface CustomerSummary {
  readonly id: string;
  readonly phone: string;
  readonly name: string;
  readonly email: string;
  readonly tags: readonly string[];
  readonly marketingConsent: Consent;
  readonly ordersCount: number;
  /** Total of the orders that were not rejected, expired, cancelled or returned. */
  readonly spentMinor: string;
  readonly lastOrderAt: Date | null;
  readonly erased: boolean;
  readonly createdAt: Date;
}

export interface CustomerAddress {
  readonly id: string;
  readonly city: string;
  readonly line1: string;
  readonly line2: string;
  readonly notes: string;
  readonly lastUsedAt: Date;
}

export interface CustomerOrder {
  readonly id: string;
  readonly number: number;
  readonly status: string;
  readonly paymentMethod: string;
  readonly totalMinor: string;
  readonly currency: string;
  readonly createdAt: Date;
}

export interface CustomerDetail extends CustomerSummary {
  readonly notes: string;
  readonly language: string;
  readonly consentAt: Date | null;
  readonly consentSource: string | null;
  readonly addresses: readonly CustomerAddress[];
  readonly orders: readonly CustomerOrder[];
  /** The segments of the store this customer is in now. */
  readonly segments: readonly { readonly id: string; readonly name: string }[];
}

export interface SegmentView {
  readonly id: string;
  readonly name: string;
  readonly rules: SegmentRulesJson;
  /** How many live customers match the rule now. */
  readonly members: number;
  readonly createdAt: Date;
}

/** The customer on an order's page, with the cash-on-delivery risk when the order is one. */
export interface OrderCustomerView {
  readonly customer: CustomerSummary | null;
  readonly risk: RiskAssessment | null;
}

export interface CustomerPage<T> {
  readonly items: readonly T[];
  readonly next: string | undefined;
}
