// What pays for an order besides its payment method (spec 18.14): gift cards, which are money already received, and
// loyalty points, which are a discount within the programme's limits. The pieces that keep them are the gift cards and
// loyalty modules; checkout asks them through this port, on the transaction of the order or of the page.
import { GIFT_ONLY_METHOD } from '../../orders/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { PaymentMethod, Quote } from '../domain/quote.ts';

/** The most cards one order may be paid with. */
export const MAX_GIFT_CARDS = 3;

export interface Redeemed {
  readonly points: bigint;
  readonly amountMinor: bigint;
}

export interface Tenders {
  giftProducts(productIds: readonly string[]): Promise<ReadonlySet<string>>;
  findCard(typed: string, at: Date): Promise<{ readonly id: string; readonly last4: string; readonly balanceMinor: bigint } | undefined>;
  takeCard(orderId: string, cardId: string, amountMinor: bigint, at: Date): Promise<boolean>;
  releaseCards(orderId: string, at: Date): Promise<void>;
  quoteRedemption(customerId: string, points: bigint, goodsMinor: bigint): Promise<Redeemed>;
  redeem(orderId: string, customerId: string, redeemed: Redeemed, at: Date): Promise<boolean>;
  releaseRedemption(orderId: string, at: Date): Promise<void>;
}

/** The shopper this request is proven to be (spec 18.14). Nobody is, until shoppers can sign in (م28). */
export interface VerifiedShopper {
  verified(input: { readonly storeId: string; readonly sessionId: string }): Promise<{ readonly customerId: string } | undefined>;
}

export const NO_VERIFIED_SHOPPER: VerifiedShopper = { verified: () => Promise.resolve(undefined) };

export interface TenderAsk {
  readonly compute: (method: PaymentMethod, pointsMinor: bigint) => Quote;
  readonly method: PaymentMethod;
  readonly codes: readonly string[];
  readonly redeem: { readonly customerId: string; readonly points: bigint } | undefined;
  readonly giftProductIds: ReadonlySet<string>;
  readonly at: Date;
}

export interface Tendered {
  readonly quote: Quote;
  readonly cards: readonly { readonly id: string; readonly last4: string; readonly amountMinor: bigint }[];
  readonly redemption: (Redeemed & { readonly customerId: string }) | undefined;
}

async function redemptionOf(tenders: Tenders, ask: TenderAsk, base: Quote): Promise<Tendered['redemption']> {
  if (ask.redeem === undefined) return undefined;
  const gifts = base.lines.filter((l) => ask.giftProductIds.has(l.productId)).reduce((sum, l) => sum + l.lineTotalMinor, 0n);
  const redeemed = await tenders.quoteRedemption(ask.redeem.customerId, ask.redeem.points, base.subtotalMinor - gifts - base.discountMinor);
  if (redeemed.points === 0n) throw new AppError('invalid', 'loyalty.nothing_to_redeem');
  return { ...redeemed, customerId: ask.redeem.customerId };
}

/** The quote with the points taken off and the cards applied to what remains. Takes nothing: `commitTenders` does. */
export async function applyTenders(tenders: Tenders | undefined, ask: TenderAsk): Promise<Tendered> {
  const typed = ask.codes.map((c) => c.trim()).filter((c) => c !== '');
  const base = ask.compute(ask.method, 0n);
  if (tenders === undefined) {
    if (typed.length > 0) throw new AppError('invalid', 'giftcards.code_invalid');
    if (ask.redeem !== undefined) throw new AppError('invalid', 'loyalty.nothing_to_redeem');
    return { quote: base, cards: [], redemption: undefined };
  }
  const redemption = await redemptionOf(tenders, ask, base);
  const points = redemption?.amountMinor ?? 0n;
  const priced = points === 0n ? base : ask.compute(ask.method, points);
  if (typed.length === 0) return { quote: priced, cards: [], redemption };
  if (typed.length > MAX_GIFT_CARDS) throw new AppError('invalid', 'giftcards.too_many');

  const found = new Map<string, { readonly id: string; readonly last4: string; readonly balanceMinor: bigint }>();
  for (const code of typed) {
    const card = await tenders.findCard(code, ask.at);
    // Wrong, spent, expired and disabled are one answer.
    if (card === undefined) throw new AppError('invalid', 'giftcards.code_invalid');
    found.set(card.id, card);
  }
  // A card cannot buy a card: the gift lines of the order are paid otherwise.
  const giftLines = priced.lines.filter((l) => ask.giftProductIds.has(l.productId)).reduce((sum, l) => sum + l.lineTotalMinor, 0n);
  const balance = [...found.values()].reduce((sum, c) => sum + c.balanceMinor, 0n);
  const unfeed = ask.compute(GIFT_ONLY_METHOD, points);
  const paidByGift = giftLines === 0n && unfeed.totalMinor > 0n && balance >= unfeed.totalMinor;
  const quote = paidByGift ? unfeed : priced;
  let remaining = quote.totalMinor - giftLines;
  const cards: { id: string; last4: string; amountMinor: bigint }[] = [];
  for (const card of found.values()) {
    const amountMinor = card.balanceMinor < remaining ? card.balanceMinor : remaining;
    if (amountMinor <= 0n) continue;
    cards.push({ id: card.id, last4: card.last4, amountMinor });
    remaining -= amountMinor;
  }
  const giftMinor = cards.reduce((sum, c) => sum + c.amountMinor, 0n);
  return { quote: { ...quote, ...(giftMinor === 0n ? {} : { giftMinor }), ...(paidByGift ? { paidByGift } : {}) }, cards, redemption };
}

/** Takes the points and the cards' money for the order, each by one conditional update: a balance that moved refuses the order. */
export async function commitTenders(tenders: Tenders | undefined, orderId: string, tendered: Tendered, at: Date): Promise<void> {
  if (tenders === undefined) return;
  const r = tendered.redemption;
  if (r !== undefined && !(await tenders.redeem(orderId, r.customerId, r, at))) throw new AppError('conflict', 'loyalty.balance_changed');
  // In the order of their ids, so two orders crossing over the same cards cannot deadlock.
  for (const card of tendered.cards.toSorted((a, b) => a.id.localeCompare(b.id))) {
    if (!(await tenders.takeCard(orderId, card.id, card.amountMinor, at))) throw new AppError('conflict', 'giftcards.balance_changed');
  }
}

/** The limit on wrong codes, per cart and per address (spec 18.14). Counting does not roll back with a refused order. */
export interface CodeAttempts {
  blocked(who: { readonly cart: string; readonly ip: string }): boolean;
  failed(who: { readonly cart: string; readonly ip: string }): void;
}
