// A payment hold (spec 18.3): the wait between a shopper choosing a method paid through a gateway and the money
// arriving. The order does not exist yet; its stock and coupon use are kept under the id it will have.
import type { OrderSnapshot, PaymentMethod } from '../../orders/index.ts';

export const HOLD_STATUSES = ['awaiting', 'paid', 'failed', 'expired', 'refunded_late'] as const;
export type HoldStatus = (typeof HOLD_STATUSES)[number];

/** How long a shopper has to pay, unless the composition says otherwise. */
export const DEFAULT_HOLD_MINUTES = 30;

export interface Hold {
  readonly storeId: string;
  /** The id the order has, or would have. */
  readonly orderId: string;
  readonly method: PaymentMethod;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly snapshot: OrderSnapshot;
  readonly status: HoldStatus;
  readonly providerRef: string | null;
  /** Where the shopper was sent to pay, written with the provider's reference. */
  readonly redirectUrl: string | null;
  readonly startKey: string;
  readonly requestHash: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly settledAt: Date | null;
  readonly reason: string;
}

/** Still waiting: the one state a hold can be paid or failed from. */
export function isAwaiting(hold: Pick<Hold, 'status'>): boolean {
  return hold.status === 'awaiting';
}

/** Ended without an order and without money: nothing more can happen to it. */
export function isWaitingForLateMoney(hold: Pick<Hold, 'status'>): boolean {
  return hold.status === 'expired';
}

/** The time is up (the sweeper has not necessarily noticed yet). */
export function isPastTime(hold: Pick<Hold, 'expiresAt'>, at: Date): boolean {
  return hold.expiresAt.getTime() <= at.getTime();
}
