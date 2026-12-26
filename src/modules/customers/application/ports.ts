// What the customers use cases need of a database, in the module's own words. Every method runs on ONE store's
// transaction; none commits. Postgres answers them in infra/.
import type { CustomerPatch } from '../domain/input.ts';
import type { RiskFacts, RiskSubject } from '../domain/risk.ts';
import type { CustomerFacts, SegmentRules } from '../domain/segments.ts';
import type { CustomerAddress, CustomerOrder, CustomerSummary, Consent } from '../domain/types.ts';

export interface ListFilter {
  /** Part of a name, an e-mail or a phone (digits, in any script). */
  readonly search?: string | undefined;
  readonly segment?: SegmentRules | undefined;
  readonly tag?: string | undefined;
  readonly after?: { readonly createdAt: Date; readonly id: string } | undefined;
  readonly limit: number;
}

export interface CustomerRow extends CustomerSummary {
  readonly notes: string;
  readonly language: string;
  readonly consentAt: Date | null;
  readonly consentSource: string | null;
}

export interface SegmentRow {
  readonly id: string;
  readonly name: string;
  /** The stored JSON, read by `parseRules`. */
  readonly rules: unknown;
  readonly createdAt: Date;
}

/** The order a customer card or a risk reading starts from. */
export interface OrderSubject extends RiskSubject {
  readonly orderId: string;
  readonly customerId: string | null;
  /** True when the order is paid in cash on delivery: the only kind the risk reading is for. */
  readonly cashOnDelivery: boolean;
  readonly createdAt: Date;
}

export interface CustomersTx {
  list(filter: ListFilter): Promise<readonly CustomerRow[]>;
  get(id: string): Promise<CustomerRow | undefined>;
  addresses(customerId: string): Promise<readonly CustomerAddress[]>;
  orders(customerId: string, limit: number): Promise<readonly CustomerOrder[]>;
  /** What a segment rule reads of one customer. */
  facts(customerId: string): Promise<CustomerFacts | undefined>;
  patch(id: string, patch: CustomerPatch, at: Date): Promise<boolean>;

  segments(): Promise<readonly SegmentRow[]>;
  segment(id: string): Promise<SegmentRow | undefined>;
  insertSegment(input: { readonly name: string; readonly rules: unknown }, at: Date): Promise<SegmentRow>;
  updateSegment(id: string, input: { readonly name: string; readonly rules: unknown }, at: Date): Promise<boolean>;
  /** False when none; a segment a discount uses cannot go (the database says so). */
  deleteSegment(id: string): Promise<boolean>;
  /** How many live customers match the rule now. */
  countMembers(rules: SegmentRules): Promise<number>;
  /** The ids of the segments among `segments` that this customer is in (the same rule, asked of the database). */
  segmentsOf(customerId: string, segments: readonly { readonly id: string; readonly rules: SegmentRules }[]): Promise<readonly string[]>;

  orderSubject(orderId: string): Promise<OrderSubject | undefined>;
  riskFacts(subject: OrderSubject): Promise<RiskFacts>;
}

export interface CustomersRepository {
  inStore<T>(storeId: string, fn: (tx: CustomersTx) => Promise<T>): Promise<T>;
}

export type { Consent };
