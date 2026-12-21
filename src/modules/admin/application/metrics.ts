// The metrics screen's use case (spec 13.5, 18): what the database counts, plus the AI spend of today against the
// cut-off in force, and the 30 days summed per currency (two currencies are never added to each other).
import type { Principal } from '../../../kernel/actor.ts';
import { requireAdmin, type AdminContext } from './context.ts';
import type { CurrencyTotal, PlatformMetrics } from './metrics-types.ts';

export async function platformMetrics(ctx: AdminContext, principal: Principal | undefined): Promise<PlatformMetrics> {
  await requireAdmin(ctx, principal);
  const now = ctx.clock.now();
  const [counted, usage] = await Promise.all([ctx.reader.metrics(now), ctx.reader.usage(now)]);
  const sums = new Map<string, { orders: number; total: bigint }>();
  for (const day of counted.daily) {
    const sum = sums.get(day.currency) ?? { orders: 0, total: 0n };
    sums.set(day.currency, { orders: sum.orders + day.orders, total: sum.total + BigInt(day.totalMinor) });
  }
  const totals: CurrencyTotal[] = [...sums].toSorted(([a], [b]) => a.localeCompare(b)).map(([currency, sum]) => ({ currency, orders: sum.orders, totalMinor: sum.total.toString() }));
  const set = usage.dailyLimitMicroUsd;
  return {
    ...counted,
    totals,
    ai: { todayMicroUsd: usage.todayMicroUsd, capMicroUsd: set ?? ctx.defaultDailyCapMicroUsd.toString(), capIsDefault: set === undefined },
    generatedAt: now,
  };
}
