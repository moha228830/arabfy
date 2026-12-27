// The merchant's question about their visitors (spec 18.11, TRF-12): for whoever may read traffic, about their own
// store, in the store's time zone. The period defaults to the last 30 days.
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { isGrain, MAX_DAYS, type TrafficReport } from '../domain/report.ts';
import type { ReportQuery, TrafficReader } from './ports.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const DEFAULT_DAYS = 30;

export interface ReportInput {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly grain?: string | undefined;
}

export interface TrafficReports {
  read(actor: Actor | undefined, input: ReportInput): Promise<TrafficReport>;
}

export interface ReportDeps {
  readonly reader: TrafficReader;
  /** The time zone of a store, by its currency (the panel home's own choice). */
  readonly zoneOf: (currency: string) => string;
  readonly clock?: Clock;
}

function todayIn(timeZone: string, now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function dayNumber(date: string): number {
  const time = Date.parse(`${date}T00:00:00Z`);
  if (!DATE.test(date) || Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date) throw new AppError('invalid', 'traffic.period_invalid');
  return time / DAY_MS;
}

export function periodOf(input: ReportInput, timeZone: string, now: Date): ReportQuery {
  const to = input.to ?? todayIn(timeZone, now);
  const last = dayNumber(to);
  const from = input.from ?? new Date((last - (DEFAULT_DAYS - 1)) * DAY_MS).toISOString().slice(0, 10);
  const first = dayNumber(from);
  if (first > last || last - first >= MAX_DAYS) throw new AppError('invalid', 'traffic.period_invalid');
  const grain = input.grain ?? 'day';
  if (!isGrain(grain)) throw new AppError('invalid', 'traffic.period_invalid');
  return { from, to, grain };
}

export function createTrafficReports(deps: ReportDeps): TrafficReports {
  const clock = deps.clock ?? systemClock;
  return {
    async read(actor, input) {
      if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
      const who = requireScope(actor, actor.storeId, 'read_traffic');
      return deps.reader.read(who.storeId, deps.zoneOf, (timeZone) => periodOf(input, timeZone, clock.now()));
    },
  };
}
