// Returns (spec 18.7): what the merchant asks back, what came back, and what it is worth. The rules here are the ones the database
// holds again (migration 0106); `returnLineAmount` is the twin of the SQL function `order_line_net_amount`, and a test makes them agree.

export const RETURN_STATUSES = ['requested', 'approved', 'refused', 'received'] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const DISPOSITIONS = ['restock', 'write_off'] as const;
export type Disposition = (typeof DISPOSITIONS)[number];

/** The statuses by name, so no code compares a status to a text of its own. */
export const RETURNED: { readonly [K in ReturnStatus]: K } = { requested: 'requested', approved: 'approved', refused: 'refused', received: 'received' };

export interface ReturnLineView {
  readonly orderLineId: string;
  readonly quantity: number;
  /** Null until the return is received. */
  readonly receivedQuantity: number | null;
  readonly disposition: Disposition | null;
  readonly refundMinor: string;
}

export interface ReturnView {
  readonly id: string;
  readonly number: number;
  readonly status: ReturnStatus;
  readonly reason: string;
  readonly decisionNote: string;
  /** The delivery fee that goes back with this return (0 when it does not). */
  readonly refundShippingMinor: string;
  readonly refundId: string | null;
  readonly refundedMinor: string;
  readonly requestedBy: { readonly kind: string; readonly id: string };
  readonly requestedAt: Date;
  readonly decidedAt: Date | null;
  readonly receivedAt: Date | null;
  readonly lines: readonly ReturnLineView[];
}

/** How much of a line may still be asked back: what was delivered, less what live returns already hold (what came back, for a received one). */
export function returnableQuantity(delivered: number, returns: readonly ReturnView[], orderLineId: string): number {
  let held = 0;
  for (const r of returns) {
    if (r.status === RETURNED.refused) continue;
    for (const line of r.lines) if (line.orderLineId === orderLineId) held += r.status === RETURNED.received ? (line.receivedQuantity ?? 0) : line.quantity;
  }
  return Math.max(0, delivered - held);
}

/**
 * What a quantity of a line is worth to the shopper: the line's value less its share of the order's discount (by value, the last line
 * taking what is left), taken quantity by quantity so that the parts add up to the whole. `lines` are the order's lines by position.
 */
export function returnLineAmount(
  discountMinor: bigint,
  lines: readonly { readonly id: string; readonly quantity: number; readonly lineTotalMinor: bigint }[],
  lineId: string,
  earlier: number,
  quantity: number,
): bigint {
  const index = lines.findIndex((l) => l.id === lineId);
  const line = lines[index];
  if (line === undefined) throw new RangeError('the line is not in the order');
  const total = lines.reduce((sum, l) => sum + l.lineTotalMinor, 0n);
  let share = 0n;
  if (discountMinor > 0n && total > 0n) {
    if (index === lines.length - 1) share = discountMinor - lines.slice(0, index).reduce((sum, l) => sum + (discountMinor * l.lineTotalMinor) / total, 0n);
    else share = (discountMinor * line.lineTotalMinor) / total;
  }
  const net = line.lineTotalMinor - share;
  const per = BigInt(line.quantity);
  return (net * BigInt(earlier + quantity)) / per - (net * BigInt(earlier)) / per;
}
