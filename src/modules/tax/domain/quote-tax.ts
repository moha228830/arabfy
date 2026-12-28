// The tax a quote carries, and the one step that adds it to a cart (spec 18.8). Checkout calls `taxOfCart` after the
// cash-on-delivery fee; the order freezes the answer.
import { computeTax, type TaxResult } from './calc.ts';
import type { Seller, TaxSetup } from './settings.ts';

export interface QuoteTax extends TaxResult {
  readonly seller: Seller;
}

export interface CartForTax {
  readonly lines: readonly { readonly productId: string; readonly lineTotalMinor: bigint }[];
  readonly discountMinor: bigint;
  readonly deliveryMinor: bigint;
  readonly codFeeMinor: bigint;
}

/** What the cart carries in tax, or none when the store is not registered. */
export function taxOfCart(setup: TaxSetup | undefined, exemptProductIds: ReadonlySet<string>, cart: CartForTax, giftProductIds: ReadonlySet<string> = new Set()): QuoteTax | undefined {
  if (setup === undefined) return undefined;
  const result = computeTax({
    terms: setup.terms,
    lines: cart.lines.map((l) => ({ lineTotalMinor: l.lineTotalMinor, exempt: exemptProductIds.has(l.productId) || giftProductIds.has(l.productId), undiscounted: giftProductIds.has(l.productId) })),
    discountMinor: cart.discountMinor,
    deliveryMinor: cart.deliveryMinor,
    codFeeMinor: cart.codFeeMinor,
  });
  return { ...result, seller: setup.seller };
}
