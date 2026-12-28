// The one write of a customer's marketing consent that other modules ask for, on their own transaction.
// `Scope` is what the caller's database driver calls that transaction: only the infrastructure names it.
import type { Consent } from '../domain/types.ts';

/** The customer by id, or the customer of an order. */
export type ConsentTarget = { readonly customerId: string } | { readonly orderId: string };

/** An erased customer, and one who already answers this value, are left as they are. */
export type RecordMarketingConsent<Scope> = (tx: Scope, storeId: string, target: ConsentTarget, value: Exclude<Consent, 'unknown'>, source: 'checkout' | 'unsubscribe', at: Date) => Promise<void>;
