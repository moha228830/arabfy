// The checkout contract is written twice: in src/modules/checkout/domain/quote.ts (checkout's,
// the source of truth) and in src/modules/orders/application/checkout.ts (orders', because a
// module reaches another only through its index.ts). This test fails to compile when the two
// stop being the same type in both directions, so main.ts can hand checkout's hold to orders.
import { describe, expect, it } from 'vitest';
import type { Tx } from '../../src/kernel/db/index.ts';
import type { CheckoutHold as CheckoutsHold, Quote as CheckoutsQuote, QuoteRequest as CheckoutsRequest } from '../../src/modules/checkout/index.ts';
import type { CheckoutHold as OrdersHold, Quote as OrdersQuote, QuoteRequest as OrdersRequest } from '../../src/modules/orders/index.ts';

// Each line compiles only when the first type is assignable to the second.
const holdToOrders = (hold: CheckoutsHold<Tx>): OrdersHold<Tx> => hold;
const holdToCheckout = (hold: OrdersHold<Tx>): CheckoutsHold<Tx> => hold;
const quoteToOrders = (quote: CheckoutsQuote): OrdersQuote => quote;
const quoteToCheckout = (quote: OrdersQuote): CheckoutsQuote => quote;
const requestToOrders = (request: CheckoutsRequest): OrdersRequest => request;
const requestToCheckout = (request: OrdersRequest): CheckoutsRequest => request;

describe('the checkout contract', () => {
  it('is the same type on both sides (checked when the file compiles)', () => {
    expect([holdToOrders, holdToCheckout, quoteToOrders, quoteToCheckout, requestToOrders, requestToCheckout]).toHaveLength(6);
  });
});
