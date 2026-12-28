// A partial refund by lines (spec 18.3) and the payments section of an order, as the panel reads them.
// Money is minor units as text, like every amount the orders module returns.
import type { LedgerKind } from './ledger.ts';
import type { PaymentMethod } from './machines.ts';

/** Where money goes back when gift cards paid part of the order: the cards, or the way the rest was paid (spec 18.14). */
export type RefundTo = 'gift_card' | 'original';

/** What the merchant asks: a quantity of some lines, optionally with the shipping, and why. */
export interface RefundInput {
  readonly lines: readonly { readonly lineId: string; readonly quantity: number; readonly restock?: boolean | undefined }[];
  /** Minor units of the delivery fee to give back too, as digits. */
  readonly shippingMinor?: string | undefined;
  readonly reason?: string | undefined;
  readonly refundTo?: RefundTo | undefined;
}

export interface RefundLineView {
  readonly lineId: string;
  readonly quantity: number;
  /** The line's unit price times the quantity: no other amount is possible. */
  readonly amountMinor: string;
  readonly restock: boolean;
}

export interface RefundView {
  readonly id: string;
  readonly amountMinor: string;
  readonly shippingMinor: string;
  readonly reason: string;
  readonly actor: { readonly kind: string; readonly id: string };
  readonly at: Date;
  readonly lines: readonly RefundLineView[];
}

export interface LedgerEntryView {
  readonly id: string;
  readonly kind: LedgerKind;
  readonly amountMinor: string;
  /** How much of the row is gift card money. */
  readonly giftMinor: string;
  readonly currency: string;
  readonly provider: PaymentMethod;
  readonly providerRef: string | null;
  readonly refundId: string | null;
  readonly actor: { readonly kind: string; readonly id: string };
  readonly at: Date;
}

/** The «المدفوعات» section of an order: its rows, its partial refunds, and what can still go back. */
export interface PaymentLedgerView {
  readonly currency: string;
  readonly entries: readonly LedgerEntryView[];
  readonly refunds: readonly RefundView[];
  readonly netCapturedMinor: string;
  readonly refundedMinor: string;
  readonly refundableMinor: string;
  /** What gift cards paid and have not had back: the merchant may choose where a refund goes (spec 18.14). */
  readonly giftRefundableMinor: string;
}

export interface RefundResult {
  readonly refund: RefundView;
  readonly refundableMinor: string;
}
