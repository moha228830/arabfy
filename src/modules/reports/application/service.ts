// Reading a report (spec 18.10): the range in the store's own days, the numbers from the aggregate tables only, net
// sales worked out here, and the comparison with the period before. `read_reports` for every one; the tax report only
// for a store registered for tax.
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { timeZoneOf } from '../../overview/index.ts';
import { CHART_COLUMN, COLUMNS, TOP_LIMIT, parseReportKind, periodStart, periodsOf, previousRange, rangeOf, todayIn, type Column, type Period, type ReportKind } from '../domain/reports.ts';
import type { ReportReader, Row, Scope } from './ports.ts';

export { PERIODS, REPORT_KINDS } from '../domain/reports.ts';

export interface ReportQuery {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly by?: Period | undefined;
  readonly lang?: 'ar' | 'en' | undefined;
}

export interface ReportView {
  readonly kind: ReportKind;
  readonly currency: string;
  readonly timeZone: string;
  readonly from: string;
  readonly to: string;
  readonly by: Period;
  readonly columns: readonly Column[];
  readonly chart: string;
  readonly rows: readonly Row[];
  readonly totals: Row | null;
  /** The same totals for the period just before, where a comparison means something. */
  readonly previous: Row | null;
}

export interface ReportService {
  read(actor: Actor | undefined, kind: string, query: ReportQuery): Promise<ReportView>;
}

export interface ReportDeps {
  readonly reader: ReportReader;
  readonly clock?: Clock;
}

const big = (row: Row | undefined, key: string): bigint => BigInt(row?.[key] ?? '0');

function sum(rows: readonly Row[], columns: readonly Column[]): Row {
  return Object.fromEntries(columns.filter((c) => c.type === 'money' || c.type === 'number').map((c) => [c.key, String(rows.reduce((total, row) => total + big(row, c.key), 0n))]));
}

/** The derived columns: net sales is gross less discounts less the goods refunded (spec 18.10). */
function derive(kind: ReportKind, row: Row): Row {
  if (kind === 'sales') return { ...row, net: String(big(row, 'gross') - big(row, 'discounts') - big(row, 'goods_refunded')) };
  if (kind === 'products' || kind === 'variants' || kind === 'collections') return { ...row, net: String(big(row, 'gross') - big(row, 'discounts') - big(row, 'refunded')) };
  if (kind === 'top-customers') return { ...row, total: row['gross'] ?? '0', net: String(big(row, 'gross') - big(row, 'refunded')) };
  if (kind === 'tax') return { ...row, net_taxable: String(big(row, 'taxable') - big(row, 'credit_taxable')), net_vat: String(big(row, 'vat') - big(row, 'credit_vat')) };
  return row;
}

const ITEM_OF = { products: 'product', variants: 'variant', collections: 'collection', discounts: 'discount', 'top-customers': 'customer' } as const;

export function createReportService(deps: ReportDeps): ReportService {
  const clock = deps.clock ?? systemClock;

  async function series(kind: ReportKind, scope: Scope, by: Period): Promise<readonly Row[]> {
    const days = await deps.reader.days(scope);
    const buckets = new Map<string, Row[]>(periodsOf(scope.range, by).map((period) => [period, []]));
    for (const day of days) buckets.get(periodStart(day.day, by))?.push(day);
    const columns = COLUMNS[kind];
    return [...buckets].map(([period, found]) => derive(kind, { period, ...sum(found, columns.filter((c) => c.key !== 'net')) }));
  }

  async function rows(kind: ReportKind, scope: Scope, by: Period): Promise<readonly Row[]> {
    if (kind === 'sales' || kind === 'refunds' || kind === 'customers') return series(kind, scope, by);
    if (kind === 'payments') return deps.reader.payments(scope);
    if (kind === 'carriers') return deps.reader.carriers(scope);
    const found = kind === 'tax' ? await deps.reader.tax(scope) : await deps.reader.items(scope, ITEM_OF[kind], TOP_LIMIT);
    return found.map((row) => derive(kind, row));
  }

  return {
    async read(actor, name, query) {
      const kind = parseReportKind(name);
      if (kind === undefined) throw new AppError('not_found', 'reports.kind_unknown');
      if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
      const who = requireScope(actor, actor.storeId, 'read_reports');
      const facts = await deps.reader.storeFacts(who.storeId);
      if (!isCurrencyCode(facts.currency)) throw new AppError('not_found', 'store.not_found');
      if (kind === 'tax' && !facts.taxRegistered) throw new AppError('invalid', 'reports.tax_not_registered');
      const zone = timeZoneOf(facts.currency);
      const range = rangeOf(query.from, query.to, todayIn(clock.now(), zone));
      const by = query.by ?? 'day';
      const scope: Scope = { storeId: who.storeId, zone, range, lang: query.lang ?? 'ar' };
      const columns = COLUMNS[kind];
      const found = await rows(kind, scope, by);
      // A ranking that was cut at TOP_LIMIT has no honest total; the others add up.
      const ranking = kind === 'products' || kind === 'variants' || kind === 'collections' || kind === 'discounts' || kind === 'top-customers';
      const totals = ranking || kind === 'tax' ? null : sum(found, columns);
      const previous = kind === 'sales' || kind === 'refunds' ? sum(await series(kind, { ...scope, range: previousRange(range) }, by), columns) : null;
      return { kind, currency: facts.currency, timeZone: zone, from: range.from, to: range.to, by, columns, chart: CHART_COLUMN[kind], rows: found, totals, previous };
    },
  };
}
