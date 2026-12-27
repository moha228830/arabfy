// What a partial refund gives back for some units of a line, as the server works it out (spec 18.8): the unit price for an order of a
// store that is not registered for tax; for a taxed order the line's net paid share (its total less its share of the discount, plus its
// tax when prices were exclusive), half up on the units refunded so far. The panel only previews it: the server decides.
import type { OrderBase } from '../api/sales-schemas.ts';

const shareOf = (amount: bigint, part: bigint, whole: bigint): bigint => (whole === 0n ? 0n : (2n * amount * part + whole) / (2n * whole));

export function refundOfUnits(order: OrderBase, line: OrderBase['lines'][number], before: number, quantity: number): bigint {
  if (order.tax === undefined || line.tax === undefined) return BigInt(line.unitPriceMinor) * BigInt(quantity);
  const net = BigInt(line.lineTotalMinor) - BigInt(line.tax.discountShareMinor) + (order.tax.inclusive ? 0n : BigInt(line.tax.taxMinor));
  const whole = BigInt(line.quantity);
  return shareOf(net, BigInt(before + quantity), whole) - shareOf(net, BigInt(before), whole);
}

/** The most delivery a refund may give back: the fee, and its tax when prices were exclusive. */
export const shippingCapOf = (order: OrderBase): bigint => BigInt(order.deliveryMinor) + (order.tax === undefined || order.tax.inclusive ? 0n : BigInt(order.tax.deliveryMinor));
