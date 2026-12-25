// What the payments module asks of orders on ONE transaction (spec 18.3): everything an order's own transaction
// holds, and the stock taken a second time for money that arrived after the hold's time was up.
import type { OrdersTransaction } from './ports.ts';

/** Stock for an order whose first reservation was given back. */
export interface LateStock {
  /** Takes the stock of the lines, all or none; answers whether it did. A refusal is no error: the transaction stays usable. */
  reserveLate(input: { orderId: string; variantIds: readonly string[]; quantities: readonly number[] }, by: { readonly kind: string; readonly id: string }): Promise<boolean>;
}

export type OnlineTransaction = OrdersTransaction & LateStock;
