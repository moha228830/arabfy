// Commission (spec 18.14), pure: the rate times what the order still stands for, half up in minor units.
import { percentOfMoney, money } from '../../../kernel/money/money.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';

export function commissionOf(keptMinor: bigint, ratePercent: string, currency: CurrencyCode): bigint {
  return keptMinor <= 0n ? 0n : percentOfMoney(money(keptMinor, currency), ratePercent, 'half-up').minor;
}

export type CommissionStatus = 'pending' | 'payable' | 'paid' | 'none' | 'reversal';

export interface CommissionFacts {
  readonly commissionMinor: bigint;
  /** What was already paid for this order (net of earlier reversals). */
  readonly paidMinor: bigint;
  readonly completedAt: Date | null;
  readonly ended: boolean;
}

/**
 * Where an order's commission stands. `due` is what the next payment would carry for it: the commission less what was paid,
 * once the order is completed and its return window passed; a negative due (a refund after payment) is carried at once.
 */
export function standing(f: CommissionFacts, windowDays: number, now: Date): { readonly status: CommissionStatus; readonly dueMinor: bigint } {
  const ready = f.completedAt !== null && now.getTime() - f.completedAt.getTime() >= windowDays * 86_400_000;
  const owed = f.commissionMinor - f.paidMinor;
  if (owed < 0n) return { status: 'reversal', dueMinor: owed };
  if (f.commissionMinor === 0n) return { status: f.paidMinor > 0n ? 'paid' : 'none', dueMinor: 0n };
  if (owed === 0n) return { status: 'paid', dueMinor: 0n };
  if (ready) return { status: 'payable', dueMinor: owed };
  return { status: f.ended ? 'none' : 'pending', dueMinor: 0n };
}
