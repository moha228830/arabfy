// What every way of taking money implements (spec 18.3): the built-in cash on delivery and
// transfer, the fake used in tests, and every gateway from m20 on. One contract test
// (test/payments/provider-contract.test.ts) runs against each of them.
//
// A provider never sees the database and never decides an order's state: it starts a
// payment, reads what its own server tells us, gives money back and answers where a payment
// stands. The payments module turns its answers into ledger rows and order actions.
import type { PaymentMethod } from '../../orders/index.ts';

/** What the shopper is asked to pay, for one order not yet made (its id is fixed in advance). */
export interface PaymentRequest {
  readonly storeId: string;
  /** The order the payment is for; the order row is made only once the payment succeeds. */
  readonly orderId: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  /** Where the shopper comes back to after the provider's page. */
  readonly returnUrl: string;
  /** Unique per attempt: asking twice with the same key starts one payment. */
  readonly idempotencyKey: string;
}

export type PaymentStart =
  /** Nothing to do online: the money is collected later by the merchant (cash on delivery, transfer). */
  | { readonly kind: 'offline' }
  /** The shopper is sent to the provider's page or hosted fields; card data never reaches our servers. */
  | { readonly kind: 'redirect'; readonly url: string; readonly providerRef: string };

/**
 * A notification from the provider's server, after its signature was checked by the provider itself. `occurredAt` is when the
 * provider says it happened, for a provider that says (the entry of m20 refuses one that is a day old); the fake does not.
 */
export type PaymentEvent =
  | { readonly kind: 'captured'; readonly providerRef: string; readonly orderId: string; readonly amountMinor: bigint; readonly currency: string; readonly eventId: string; readonly occurredAt?: Date | undefined }
  | { readonly kind: 'failed'; readonly providerRef: string; readonly orderId: string; readonly reason: string; readonly eventId: string; readonly occurredAt?: Date | undefined }
  | { readonly kind: 'refunded'; readonly providerRef: string; readonly orderId: string; readonly amountMinor: bigint; readonly eventId: string; readonly occurredAt?: Date | undefined };

export interface RefundRequest {
  readonly storeId: string;
  readonly orderId: string;
  readonly providerRef: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly idempotencyKey: string;
  /**
   * What was already given back of this payment before this refund. A gateway that has no key of its own for a refund uses it to
   * tell "already done" from "not yet": if it has given back at least this much plus `amountMinor`, this refund was done.
   */
  readonly refundedBeforeMinor: bigint;
}

export type RefundResult = { readonly kind: 'done'; readonly providerRef: string } | { readonly kind: 'offline' } | { readonly kind: 'refused'; readonly reason: string };

export type PaymentState = 'pending' | 'captured' | 'failed' | 'refunded' | 'unknown';

/** The raw notification as it reached us: the body untouched (signatures are over bytes) and the headers. */
export interface IncomingNotification {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  /** The query string of the request, for a provider that signs it (a hash in the address). Absent when there is none. */
  readonly query?: Readonly<Record<string, string>> | undefined;
}

export interface PaymentProvider {
  /** The payment method this provider takes. */
  readonly method: PaymentMethod;
  start(request: PaymentRequest): Promise<PaymentStart>;
  /**
   * Reads a notification: checks its signature, then says what happened. Undefined for one it does not recognise
   * (it is acknowledged and dropped). A bad signature throws.
   */
  parseNotification(notification: IncomingNotification): Promise<PaymentEvent | undefined>;
  /** Gives money back. The built-in providers answer `offline`: the merchant returns cash or a transfer by hand. */
  refund(request: RefundRequest): Promise<RefundResult>;
  /** Asks the provider where a payment stands (a missed notification is found this way). */
  status(storeId: string, providerRef: string): Promise<PaymentState>;
}
