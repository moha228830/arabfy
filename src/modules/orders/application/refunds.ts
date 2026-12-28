// Partial refunds by lines, and the payments section of an order (spec 18.3).
// A refund gives back a quantity of some lines (each at its unit price) and, if the merchant wants, the shipping.
// It never refunds all that is left: refunding everything is cancel, back or return, so the order's machine stays true.
// Everything here is checked again by the database under the order's row lock, so two refunds at once cannot both pass.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { netCaptured, refundable } from '../domain/ledger.ts';
import { isCollected } from '../domain/machines.ts';
import type { PaymentLedgerView, RefundInput, RefundLineView, RefundResult, RefundView } from '../domain/refunds.ts';
import type { OrderView } from '../domain/types.ts';
import { asActor, knownOrderId, type OrdersContext } from './context.ts';
import { giftShare, sumsOf, tenderSums } from './ledger.ts';

const MAX_REASON = 500;
const DIGITS = /^[0-9]{1,15}$/u;

interface Plan {
  readonly amount: bigint;
  readonly shipping: bigint;
  readonly lines: readonly (RefundLineView & { readonly variantId: string })[];
}

/** Half up, in whole minor units: round(amount * part / whole). */
const shareOf = (amount: bigint, part: bigint, whole: bigint): bigint => (whole === 0n ? 0n : (2n * amount * part + whole) / (2n * whole));

/**
 * What `quantity` more units of a line give back. An order of a store that is not registered gives back the unit price. A taxed order
 * gives back the line's net paid amount (its total less its share of the order discount, plus its tax when prices were exclusive), in
 * proportion to the units, half up on the units refunded so far: the refunds of a line add up to exactly what was paid for it.
 */
export function lineRefund(order: OrderView, line: OrderView['lines'][number], before: number, quantity: number): bigint {
  const tax = line.tax;
  if (order.tax === undefined || tax === undefined) return BigInt(line.unitPriceMinor) * BigInt(quantity);
  const net = BigInt(line.lineTotalMinor) - BigInt(tax.discountShareMinor) + (order.tax.inclusive ? 0n : BigInt(tax.taxMinor));
  const whole = BigInt(line.quantity);
  return shareOf(net, BigInt(before + quantity), whole) - shareOf(net, BigInt(before), whole);
}

/** The most delivery a refund may give back: the delivery fee, and its tax when prices were exclusive. */
const shippingCap = (order: OrderView): bigint => BigInt(order.deliveryMinor) + (order.tax === undefined || order.tax.inclusive ? 0n : BigInt(order.tax.deliveryMinor));

/** What the refund is, or the refusal. `prior` is every refund the order already has. */
function plan(order: OrderView, prior: readonly RefundView[], refundableNow: bigint, input: RefundInput): Plan {
  if (input.lines.length === 0) throw new AppError('invalid', 'payments.refund_lines_required');
  const refundedBefore = new Map<string, number>();
  let shippingBefore = 0n;
  for (const refund of prior) {
    shippingBefore += BigInt(refund.shippingMinor);
    for (const line of refund.lines) refundedBefore.set(line.lineId, (refundedBefore.get(line.lineId) ?? 0) + line.quantity);
  }
  const seen = new Set<string>();
  const lines: (RefundLineView & { readonly variantId: string })[] = [];
  for (const asked of input.lines) {
    const line = order.lines.find((l) => l.id === asked.lineId);
    if (line === undefined || seen.has(asked.lineId)) throw new AppError('invalid', 'payments.refund_line_unknown');
    seen.add(asked.lineId);
    if (!Number.isInteger(asked.quantity) || asked.quantity < 1) throw new AppError('invalid', 'payments.refund_quantity_invalid');
    if (asked.quantity + (refundedBefore.get(line.id) ?? 0) > line.quantity) throw new AppError('conflict', 'payments.refund_quantity_exceeds');
    lines.push({ lineId: line.id, variantId: line.variantId, quantity: asked.quantity, amountMinor: lineRefund(order, line, refundedBefore.get(line.id) ?? 0, asked.quantity).toString(), restock: asked.restock === true });
  }
  if (input.shippingMinor !== undefined && !DIGITS.test(input.shippingMinor)) throw new AppError('invalid', 'payments.refund_shipping_invalid');
  const shipping = BigInt(input.shippingMinor ?? '0');
  if (shipping + shippingBefore > shippingCap(order)) throw new AppError('conflict', 'payments.refund_shipping_exceeds');
  const amount = lines.reduce((sum, l) => sum + BigInt(l.amountMinor), 0n) + shipping;
  if (amount === 0n) throw new AppError('invalid', 'payments.refund_amount_zero');
  if (amount > refundableNow) throw new AppError('conflict', 'payments.refund_exceeds');
  if (amount === refundableNow) throw new AppError('conflict', 'payments.refund_everything_by_action');
  return { amount, shipping, lines };
}

/** One partial refund of a collected order, with its ledger row and the stock the merchant ticked, in one transaction. */
export async function refundOrder(ctx: OrdersContext, actor: Actor | undefined, orderId: string, input: RefundInput): Promise<RefundResult> {
  const reason = (input.reason ?? '').trim();
  if (reason.length > MAX_REASON) throw new AppError('invalid', 'orders.text_too_long');
  return asActor(ctx, actor, 'write_orders', async (tx, who, at) => {
    const order = await tx.lockOrder(knownOrderId(orderId));
    if (order === undefined) throw new AppError('not_found', 'orders.not_found');
    if (!isCollected(order.paymentStatus)) throw new AppError('conflict', 'payments.refund_not_collected');
    const entries = await tx.ledgerEntries(order.id);
    const sums = sumsOf(entries);
    const refundableNow = refundable(sums);
    const chosen = plan(order, await tx.refundsOf(order.id), refundableNow, input);
    const id = ctx.newId();
    const by = { kind: who.kind, id: who.id };
    await tx.addRefund({ id, orderId: order.id, amountMinor: chosen.amount, shippingMinor: chosen.shipping, reason, lines: chosen.lines }, by);
    const written = await tx.appendLedger(
      { id: ctx.newId(), orderId: order.id, kind: 'refund', amountMinor: chosen.amount, giftMinor: giftShare(entries, chosen.amount, input.refundTo), currency: order.currency, provider: order.paymentMethod, providerRef: null, idempotencyKey: `refund:${id}`, refundId: id },
      by,
    );
    if (!written) throw new AppError('internal', 'payments.refund_not_written');
    for (const line of chosen.lines) {
      if (line.restock) await tx.restockLine({ orderId: order.id, variantId: line.variantId, quantity: line.quantity, refundId: id }, by);
    }
    const view: RefundView = {
      id,
      amountMinor: chosen.amount.toString(),
      shippingMinor: chosen.shipping.toString(),
      reason,
      actor: by,
      at,
      lines: chosen.lines.map(({ lineId, quantity, amountMinor, restock }) => ({ lineId, quantity, amountMinor, restock })),
    };
    return { refund: view, refundableMinor: (refundableNow - chosen.amount).toString() };
  });
}

/** The ledger of one order for the panel: every row, every partial refund, and what is left to give back. */
export function paymentLedger(ctx: OrdersContext, actor: Actor | undefined, orderId: string): Promise<PaymentLedgerView> {
  return asActor(ctx, actor, 'read_orders', async (tx) => {
    const order = await tx.order(knownOrderId(orderId));
    if (order === undefined) throw new AppError('not_found', 'orders.not_found');
    const entries = await tx.ledgerEntries(order.id);
    const sums = sumsOf(entries);
    return {
      currency: order.currency,
      entries,
      refunds: await tx.refundsOf(order.id),
      netCapturedMinor: netCaptured(sums).toString(),
      refundedMinor: sums.refunded.toString(),
      refundableMinor: refundable(sums).toString(),
      giftRefundableMinor: tenderSums(entries).giftLeft.toString(),
    };
  });
}
