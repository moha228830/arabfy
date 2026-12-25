// The payment ledger of an order (spec 18.3): every movement of money is one row, added and
// never changed. The order's payment status follows the ledger; these functions say how, and
// the database holds the same rules (0060_payment_ledger.sql and the deferred check after it),
// so neither the code nor a hand-written statement can make the two disagree.
//
// Amounts are minor units in the order's currency, as bigint, always positive: the kind says
// which way the money went.
import type { PaymentMethod, PaymentStatus } from './machines.ts';

export const LEDGER_KINDS = ['capture', 'refund', 'correction'] as const;
/**
 * - capture: money reached the merchant.
 * - refund: money went back to the shopper.
 * - correction: the merchant takes back a capture recorded by mistake (`fix_uncollect`).
 * A payment that has no order yet (started at a gateway, failed, given up) is not here: it is a row of
 * payment_holds, and its capture becomes the first ledger row in the transaction that makes the order.
 */
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export interface LedgerEntry {
  readonly id: string;
  readonly orderId: string;
  readonly kind: LedgerKind;
  /** Positive minor units. */
  readonly amountMinor: bigint;
  readonly currency: string;
  /** The method's provider: the built-in `cod` and `manual`, or the gateway's id. */
  readonly provider: PaymentMethod;
  /** The provider's own reference for the payment, when it has one. */
  readonly providerRef: string | null;
  /** Unique per store and provider: the same notification or the same capture twice writes nothing the second time. */
  readonly idempotencyKey: string;
  /** The partial refund this row pays out, when it is one. */
  readonly refundId: string | null;
  readonly at: Date;
}

export interface LedgerSums {
  readonly captured: bigint;
  readonly corrected: bigint;
  readonly refunded: bigint;
}

export function ledgerSums(entries: readonly Pick<LedgerEntry, 'kind' | 'amountMinor'>[]): LedgerSums {
  let captured = 0n;
  let corrected = 0n;
  let refunded = 0n;
  for (const e of entries) {
    if (e.kind === 'capture') captured += e.amountMinor;
    else if (e.kind === 'correction') corrected += e.amountMinor;
    else if (e.kind === 'refund') refunded += e.amountMinor;
  }
  return { captured, corrected, refunded };
}

/** What the merchant holds of the order's money: captured, less what was taken back as a mistake. */
export const netCaptured = (s: LedgerSums): bigint => s.captured - s.corrected;
/** What can still go back to the shopper. */
export const refundable = (s: LedgerSums): bigint => netCaptured(s) - s.refunded;

/**
 * What is wrong between an order's payment status and its ledger; empty when they agree.
 * - collected: the net capture is the order's total (a partial refund keeps it collected).
 * - pending, voided: nothing is captured net, and nothing was refunded.
 * - refunded: money was captured and some went back (an order whose total is nil has nothing to capture or to give back).
 * Always: the net capture never exceeds the total, and the refunds never exceed the net capture.
 */
export function ledgerProblems(status: PaymentStatus, totalMinor: bigint, s: LedgerSums): readonly string[] {
  const problems: string[] = [];
  const net = netCaptured(s);
  if (s.corrected > s.captured) problems.push('more corrected than captured');
  if (net > totalMinor) problems.push('more captured than the order total');
  if (s.refunded > net) problems.push('more refunded than captured');
  if (status === 'collected' && net !== totalMinor) problems.push('collected but the net capture is not the total');
  if ((status === 'pending' || status === 'voided') && (net !== 0n || s.refunded !== 0n)) problems.push(`${status} but money is captured or refunded`);
  if (status === 'refunded' && totalMinor > 0n && (net === 0n || s.refunded === 0n)) problems.push('refunded without a capture and a refund');
  return problems;
}
