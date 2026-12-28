// What another module asks of orders to add one line to an order after it is made (spec 18.15). The order is the orders
// module's table, so the write is its own; the caller prices the line and passes its own transaction.

export interface AddedOrderLine {
  readonly lineId: string;
  readonly variantId: string;
  readonly productId: string;
  readonly quantity: number;
  readonly unitPriceMinor: bigint;
  readonly lineTotalMinor: bigint;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly sku: string | null;
  readonly unitAr: string;
  readonly unitEn: string;
  readonly discountMinor: bigint;
  readonly discountShareMinor: bigint;
  readonly taxableMinor: bigint;
  readonly taxMinor: bigint;
  readonly taxExempt: boolean;
  /** What exclusive prices add to the total; zero otherwise. */
  readonly taxAddedMinor: bigint;
}

/** `Scope` is what the caller's database driver calls its transaction: only the infrastructure names it. */
export type AddOfferLine<Scope> = (tx: Scope, storeId: string, order: { readonly id: string; readonly status: string }, line: AddedOrderLine, at: Date) => Promise<void>;
