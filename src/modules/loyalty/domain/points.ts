// Loyalty points (spec 18.14), pure: what an order earns, and how many points may pay for it.
import { CURRENCIES, type CurrencyCode } from '../../../kernel/money/currencies.ts';

export interface EarnTerms {
  /** Points per one unit of the currency, a decimal text. */
  readonly earnRate: string;
}

/** The rate as a whole number of ten-thousandths, so no floating point touches money. */
function rateParts(rate: string): bigint {
  const [whole = '0', part = ''] = rate.split('.');
  return BigInt(whole) * 10_000n + BigInt(part.padEnd(4, '0').slice(0, 4));
}

/** Points for what was paid for goods, after discounts, without delivery or tax; rounded down. */
export function pointsEarned(keptMinor: bigint, earnRate: string, currency: CurrencyCode): bigint {
  if (keptMinor <= 0n) return 0n;
  return (keptMinor * rateParts(earnRate)) / (10n ** BigInt(CURRENCIES[currency].digits) * 10_000n);
}

export interface RedeemTerms {
  readonly pointValueMinor: bigint;
  readonly minRedeemPoints: bigint;
  readonly maxSharePercent: number;
}

export interface Redemption {
  readonly points: bigint;
  readonly amountMinor: bigint;
}

/**
 * The discount line points make: at most what was asked and what the balance holds, never more than the share of the goods
 * (after other discounts) the programme allows, and nothing below the minimum. Only whole points are spent.
 */
export function redemption(input: { readonly asked: bigint; readonly balance: bigint; readonly goodsMinor: bigint; readonly terms: RedeemTerms }): Redemption {
  const { asked, balance, goodsMinor, terms } = input;
  const cap = (goodsMinor * BigInt(terms.maxSharePercent)) / 100n;
  const byShare = cap / terms.pointValueMinor;
  let points = asked < balance ? asked : balance;
  if (points > byShare) points = byShare;
  if (points <= 0n || points < terms.minRedeemPoints) return { points: 0n, amountMinor: 0n };
  return { points, amountMinor: points * terms.pointValueMinor };
}

/**
 * What is past its date and still unspent. The rows of the available balance, oldest first: each spending takes the points
 * nearest their date first (those with no date last), and a balance owed (a take-back past zero) is paid by what comes next.
 */
export function expiredUnspent(rows: readonly { readonly points: bigint; readonly expiresAt: Date | null }[], now: Date): bigint {
  const lots: { left: bigint; until: number }[] = [];
  let owed = 0n;
  for (const row of rows) {
    if (row.points > 0n) {
      const paid = owed < row.points ? owed : row.points;
      owed -= paid;
      if (row.points > paid) lots.push({ left: row.points - paid, until: row.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY });
      continue;
    }
    let take = -row.points;
    for (const lot of lots.toSorted((a, b) => a.until - b.until)) {
      const used = lot.left < take ? lot.left : take;
      lot.left -= used;
      take -= used;
    }
    owed += take;
  }
  return lots.filter((lot) => lot.until <= now.getTime()).reduce((sum, lot) => sum + lot.left, 0n);
}
