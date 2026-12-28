// What the payment ledger and the partial refunds need from storage (spec 18.3). Kept apart from the order's own
// ports: the order moves, the ledger records the money, and each is small enough to read at once.
import type { LedgerKind } from '../domain/ledger.ts';
import type { PaymentMethod } from '../domain/machines.ts';
import type { LedgerEntryView, RefundLineView, RefundView } from '../domain/refunds.ts';
import type { Who } from '../domain/types.ts';

export interface NewLedgerRow {
  readonly id: string;
  readonly orderId: string;
  readonly kind: LedgerKind;
  /** Positive minor units. */
  readonly amountMinor: bigint;
  /** How much of the row is gift card money (spec 18.14); none when absent. */
  readonly giftMinor?: bigint | undefined;
  readonly currency: string;
  readonly provider: PaymentMethod;
  readonly providerRef: string | null;
  readonly idempotencyKey: string;
  readonly refundId: string | null;
}

export interface NewRefund {
  readonly id: string;
  readonly orderId: string;
  readonly amountMinor: bigint;
  readonly shippingMinor: bigint;
  readonly reason: string;
  /** The return this refund pays; its lines are then worth their net price (migration 0106). */
  readonly returnId?: string | undefined;
  readonly lines: readonly (RefundLineView & { readonly variantId: string })[];
}

/** The ledger rows of an order, added in the transaction of the move or the refund that made them. */
export interface PaymentLedger {
  /**
   * Adds the row, and one audit line with it. Answers false, and writes nothing, when the provider's key was used
   * before: the same capture twice is the same capture.
   */
  appendLedger(row: NewLedgerRow, who: Who): Promise<boolean>;
  /** The rows of one order, oldest first. */
  ledgerEntries(orderId: string): Promise<readonly LedgerEntryView[]>;
  /** What the order's gift cards hold for it now: what a capture takes as gift card money. */
  giftOutstanding(orderId: string): Promise<bigint>;
  /** The order a provider's key was used for, when it was. */
  ledgerKeyOrder(provider: PaymentMethod, key: string): Promise<string | undefined>;
}

/** The partial refunds of an order (order_refunds and its lines) and the stock they put back. */
export interface OrderRefunds {
  addRefund(refund: NewRefund, who: Who): Promise<void>;
  refundsOf(orderId: string): Promise<readonly RefundView[]>;
  /** Puts `quantity` of the order's variant back where the order took it; a variant that is no longer tracked takes nothing. */
  restockLine(input: { readonly orderId: string; readonly variantId: string; readonly quantity: number; readonly refundId: string }, who: Who): Promise<void>;
}
