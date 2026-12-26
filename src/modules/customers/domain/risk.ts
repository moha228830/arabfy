// How risky a cash-on-delivery order looks (spec 18.6, CUS-8). A pure sum of named signals, each with its
// points and its reason, so the merchant is told in plain words WHY. It informs the merchant and nothing
// else: no order is cancelled, held or refused because of it, and no message is sent.
//
// The signals come from this customer's own history in THIS store (returned orders, refused deliveries,
// cancellations, completed orders), from the phone (a number nobody owns: one digit over and over, or counting
// up), and from the address (too thin to deliver to, or shared with other customers who had returns).
// A customer with no history and no signal is neutral: score 0, no reason but "new customer".

export type RiskLevel = 'neutral' | 'low' | 'medium' | 'high';

export type RiskReasonCode =
  | 'new_customer'
  | 'returned_orders'
  | 'refused_deliveries'
  | 'cancelled_orders'
  | 'completed_orders'
  | 'phone_pattern'
  | 'address_thin'
  | 'address_shared_with_returns'
  | 'many_pending';

export interface RiskReason {
  readonly code: RiskReasonCode;
  /** How many orders (or customers) the reason is about; 0 when it is not a count. */
  readonly count: number;
  /** What it added to the score; below zero for what speaks for the customer. */
  readonly points: number;
}

export interface RiskAssessment {
  readonly score: number;
  readonly level: RiskLevel;
  readonly reasons: readonly RiskReason[];
}

/** What is known about the customer BEFORE this order, counted over their other orders in the store. */
export interface RiskFacts {
  /** Orders the customer placed before this one (any state). */
  readonly previousOrders: number;
  readonly completed: number;
  /** Orders that came back to the merchant. */
  readonly returned: number;
  /** Orders whose delivery was refused or failed and that were not returned after. */
  readonly refused: number;
  readonly cancelled: number;
  /** Other orders of the customer waiting for confirmation now. */
  readonly pendingOthers: number;
  /** Other customers of the store with a returned or refused order at this address. */
  readonly sharedAddressReturns: number;
}

export interface RiskSubject {
  /** The phone as stored, `+<code><national>`. */
  readonly phone: string;
  readonly city: string;
  readonly line1: string;
}

export const RISK_POINTS = {
  returnedEach: 30,
  returnedMax: 60,
  refusedEach: 20,
  refusedMax: 40,
  cancelledEach: 10,
  cancelledMax: 20,
  completedEach: -10,
  completedMax: -30,
  phonePattern: 25,
  addressThin: 15,
  addressShared: 20,
  manyPending: 10,
} as const;

export const MEDIUM_FROM = 25;
export const HIGH_FROM = 60;
const MANY_PENDING_FROM = 2;

/** One digit six times running, or six digits counting up or down: a number typed to pass a form. */
export function looksMadeUp(phone: string): boolean {
  const digits = phone.replaceAll(/\D/gu, '').slice(-9);
  if (digits.length < 6) return false;
  let same = 1;
  let up = 1;
  let down = 1;
  for (let i = 1; i < digits.length; i += 1) {
    const step = Number(digits[i]) - Number(digits[i - 1]);
    same = step === 0 ? same + 1 : 1;
    up = step === 1 ? up + 1 : 1;
    down = step === -1 ? down + 1 : 1;
    if (same >= 6 || up >= 6 || down >= 6) return true;
  }
  return false;
}

/** An address that no courier can find: a very short line, or one that is only numbers. */
export function isThinAddress(city: string, line1: string): boolean {
  const line = line1.trim();
  return city.trim().length < 2 || line.length < 6 || /^[\d\s\-.,/]+$/u.test(line);
}

const capped = (each: number, count: number, max: number): number => (each < 0 ? Math.max(each * count, max) : Math.min(each * count, max));

export function scoreCodRisk(facts: RiskFacts, subject: RiskSubject): RiskAssessment {
  const reasons: RiskReason[] = [];
  const add = (code: RiskReasonCode, count: number, points: number): void => {
    reasons.push({ code, count, points });
  };
  if (facts.returned > 0) add('returned_orders', facts.returned, capped(RISK_POINTS.returnedEach, facts.returned, RISK_POINTS.returnedMax));
  if (facts.refused > 0) add('refused_deliveries', facts.refused, capped(RISK_POINTS.refusedEach, facts.refused, RISK_POINTS.refusedMax));
  if (facts.cancelled > 0) add('cancelled_orders', facts.cancelled, capped(RISK_POINTS.cancelledEach, facts.cancelled, RISK_POINTS.cancelledMax));
  if (facts.pendingOthers >= MANY_PENDING_FROM) add('many_pending', facts.pendingOthers, RISK_POINTS.manyPending);
  if (looksMadeUp(subject.phone)) add('phone_pattern', 0, RISK_POINTS.phonePattern);
  if (isThinAddress(subject.city, subject.line1)) add('address_thin', 0, RISK_POINTS.addressThin);
  if (facts.sharedAddressReturns > 0) add('address_shared_with_returns', facts.sharedAddressReturns, RISK_POINTS.addressShared);
  // What speaks for the customer is counted against what was found, and the score never goes below zero.
  if (facts.completed > 0) add('completed_orders', facts.completed, capped(RISK_POINTS.completedEach, facts.completed, RISK_POINTS.completedMax));
  const score = Math.min(100, Math.max(0, reasons.reduce((sum, r) => sum + r.points, 0)));
  if (reasons.length === 0 && facts.previousOrders === 0) return { score: 0, level: 'neutral', reasons: [{ code: 'new_customer', count: 0, points: 0 }] };
  const level: RiskLevel = score >= HIGH_FROM ? 'high' : score >= MEDIUM_FROM ? 'medium' : 'low';
  return { score, level, reasons };
}
