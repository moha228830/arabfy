// The ledger rows a move of the order's machines writes (spec 18.3), in the move's own transaction:
//   collect        one capture of the order's total, keyed by the gateway when it sent a key, else by the order;
//   fix_uncollect  one correction of the net captured (refused when a refund exists: the ledger could not hold it);
//   cancel / back / return_after with a refund   one refund of what is still refundable.
// The database checks every row again (migration 0064), so the code and the database cannot disagree for long.
import { AppError } from '../../../kernel/errors.ts';
import { ledgerSums, netCaptured, refundable, type LedgerKind, type LedgerSums } from '../domain/ledger.ts';
import { isCollected, type OrderAction, type Transition } from '../domain/machines.ts';
import type { LedgerEntryView, RefundTo } from '../domain/refunds.ts';
import type { OrderView, Who } from '../domain/types.ts';
import type { PaymentLedger } from './ledger-ports.ts';

export interface MoneyPlan {
  readonly kind: LedgerKind;
  readonly amountMinor: bigint;
  /** How much of it is gift card money. */
  readonly giftMinor: bigint;
  readonly key: string;
  readonly providerRef: string | null;
}

export const sumsOf = (entries: readonly LedgerEntryView[]): LedgerSums => ledgerSums(entries.map((e) => ({ kind: e.kind, amountMinor: BigInt(e.amountMinor) })));

const gift = (e: LedgerEntryView): bigint => BigInt(e.giftMinor);
const other = (e: LedgerEntryView): bigint => BigInt(e.amountMinor) - BigInt(e.giftMinor);

/** The gift card money captured, net of corrections, and what of it has not gone back; and the same for the rest. */
export function tenderSums(entries: readonly LedgerEntryView[]): { readonly giftCaptured: bigint; readonly giftLeft: bigint; readonly otherLeft: bigint } {
  const of = (kind: LedgerKind, pick: (e: LedgerEntryView) => bigint): bigint => entries.filter((e) => e.kind === kind).reduce((sum, e) => sum + pick(e), 0n);
  const giftCaptured = of('capture', gift) - of('correction', gift);
  return { giftCaptured, giftLeft: giftCaptured - of('refund', gift), otherLeft: of('capture', other) - of('correction', other) - of('refund', other) };
}

/**
 * The part of a refund that goes to gift cards: all it can when the merchant chose the card, else only what the other
 * money cannot cover. Never more than the cards paid.
 */
export function giftShare(entries: readonly LedgerEntryView[], amountMinor: bigint, to: RefundTo | undefined): bigint {
  const { giftLeft, otherLeft } = tenderSums(entries);
  const share = to === 'gift_card' ? amountMinor : amountMinor - otherLeft;
  return share <= 0n ? 0n : share > giftLeft ? giftLeft : share;
}

const count = (entries: readonly LedgerEntryView[], kind: LedgerKind): number => entries.filter((e) => e.kind === kind).length;

/**
 * Whether a gateway's capture was already taken: the order is collected by that key, so there is nothing to move.
 * A key that belongs to another order, or to a capture since corrected, is refused: a key means one payment.
 */
export async function captureAlreadyTaken(ledger: Pick<PaymentLedger, 'ledgerKeyOrder'>, order: OrderView, key: string): Promise<boolean> {
  const owner = await ledger.ledgerKeyOrder(order.paymentMethod, key);
  if (owner === undefined) return false;
  if (owner === order.id && isCollected(order.paymentStatus)) return true;
  throw new AppError('conflict', 'payments.idempotency_reused');
}

/** What the move writes to the ledger, from the rows as they are before it. Nothing for a move with no money, or a nil total. */
export function planMoney(
  order: OrderView,
  action: OrderAction,
  transition: Transition,
  entries: readonly LedgerEntryView[],
  payment: { readonly providerRef: string; readonly idempotencyKey: string } | undefined,
  giftHeld = 0n,
): MoneyPlan | undefined {
  const sums = sumsOf(entries);
  if (action === 'collect') {
    const amountMinor = BigInt(order.totalMinor);
    if (amountMinor === 0n) return undefined;
    return { kind: 'capture', amountMinor, giftMinor: giftHeld > amountMinor ? amountMinor : giftHeld, key: payment?.idempotencyKey ?? `collect:${order.id}:${count(entries, 'capture')}`, providerRef: payment?.providerRef ?? null };
  }
  if (action === 'fix_uncollect') {
    if (sums.refunded > 0n) throw new AppError('conflict', 'payments.refund_exists');
    const amountMinor = netCaptured(sums);
    return amountMinor > 0n ? { kind: 'correction', amountMinor, giftMinor: tenderSums(entries).giftCaptured, key: `correct:${order.id}:${count(entries, 'correction')}`, providerRef: null } : undefined;
  }
  if (transition.refund === 'required') {
    const amountMinor = refundable(sums);
    return amountMinor > 0n ? { kind: 'refund', amountMinor, giftMinor: tenderSums(entries).giftLeft, key: `close:${order.id}`, providerRef: null } : undefined;
  }
  return undefined;
}

export async function writeMoney(ledger: Pick<PaymentLedger, 'appendLedger'>, order: OrderView, plan: MoneyPlan, newId: () => string, who: Who): Promise<void> {
  const written = await ledger.appendLedger(
    { id: newId(), orderId: order.id, kind: plan.kind, amountMinor: plan.amountMinor, giftMinor: plan.giftMinor, currency: order.currency, provider: order.paymentMethod, providerRef: plan.providerRef, idempotencyKey: plan.key, refundId: null },
    who,
  );
  if (!written) throw new AppError('conflict', 'payments.idempotency_reused');
}
