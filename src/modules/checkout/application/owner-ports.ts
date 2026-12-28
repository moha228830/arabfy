// What other modules ask of checkout for its own tables, each on the caller's transaction.
// `Scope` is what the caller's database driver calls that transaction: only the infrastructure names it.
import type { PaymentMethod } from '../domain/quote.ts';

export interface SingleUseCode {
  readonly code: string;
  readonly title: string;
  readonly percent: number;
  readonly expiresAt: Date;
  readonly productIds: readonly string[];
  readonly at: Date;
}

/** A code for one use on these products; a code the store already has is left as it is. */
export type IssueSingleUseCode<Scope> = (tx: Scope, storeId: string, code: SingleUseCode) => Promise<void>;

/** Turns a payment method on for a store that never set it; a store that did keeps its own choice. */
export type SwitchOnPaymentMethod<Scope> = (tx: Scope, storeId: string, method: PaymentMethod, at: Date) => Promise<void>;
