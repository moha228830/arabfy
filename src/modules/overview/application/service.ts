// The panel home (spec 13.4): one read for the store the actor works in. Right to read orders; the store is the
// actor's, never a parameter.
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { LATE_AFTER_HOURS, LOW_STOCK_DEFAULT, LOW_STOCK_LISTED, NOT_A_SALE, WEEK_DAYS, timeZoneOf, type Overview } from '../domain/overview.ts';
import type { OverviewRepository } from './ports.ts';

const HOUR_MS = 60 * 60 * 1000;

export interface OverviewDeps {
  readonly repository: OverviewRepository;
  readonly clock?: Clock;
}

export interface OverviewService {
  read(actor: Actor | undefined): Promise<Overview>;
}

export function createOverviewService(deps: OverviewDeps): OverviewService {
  const clock = deps.clock ?? systemClock;
  return {
    async read(actor) {
      if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
      const who = requireScope(actor, actor.storeId, 'read_orders');
      const now = clock.now();
      const facts = await deps.repository.read(who.storeId, timeZoneOf, {
        now,
        lateBefore: new Date(now.getTime() - LATE_AFTER_HOURS * HOUR_MS),
        weekDays: WEEK_DAYS,
        lowStockDefault: LOW_STOCK_DEFAULT,
        lowStockListed: LOW_STOCK_LISTED,
        notASale: NOT_A_SALE,
      });
      return {
        currency: facts.currency,
        timeZone: facts.timeZone,
        lateAfterHours: LATE_AFTER_HOURS,
        awaiting: facts.awaiting,
        orders: facts.orders,
        sales: { today: facts.today, week: facts.week },
        setup: facts.setup,
        lowStock: facts.lowStock,
      };
    },
  };
}
