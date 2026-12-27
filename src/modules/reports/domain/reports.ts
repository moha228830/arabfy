// The reports of a store (spec 18.10): what they are, their columns, and the arithmetic of a date range in the store's
// own days. Pure code. Money is always the smallest unit, as digits.
import { AppError } from '../../../kernel/errors.ts';

export const REPORT_KINDS = ['sales', 'products', 'variants', 'collections', 'payments', 'refunds', 'discounts', 'carriers', 'customers', 'top-customers', 'tax'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const PERIODS = ['day', 'week', 'month'] as const;
export type Period = (typeof PERIODS)[number];

/** The longest range a report answers, in days (three years). */
export const MAX_RANGE_DAYS = 1100;
/** The range when none is asked: today and the 29 days before it. */
export const DEFAULT_RANGE_DAYS = 30;
/** How many rows a ranking (products, customers) returns. */
export const TOP_LIMIT = 100;

export type ColumnType = 'text' | 'date' | 'number' | 'money';
export interface Column {
  readonly key: string;
  readonly type: ColumnType;
}

const money = (key: string): Column => ({ key, type: 'money' });
const count = (key: string): Column => ({ key, type: 'number' });
const text = (key: string): Column => ({ key, type: 'text' });
const date = (key: string): Column => ({ key, type: 'date' });
const ITEM = [text('name'), count('units'), money('gross'), money('discounts'), money('refunded'), money('net')];

export const COLUMNS: Readonly<Record<ReportKind, readonly Column[]>> = {
  sales: [date('period'), count('orders'), money('gross'), money('discounts'), money('goods_refunded'), money('net'), money('shipping'), money('cod_fees'), money('tax'), money('total')],
  products: ITEM,
  variants: ITEM,
  collections: ITEM,
  payments: [text('method'), money('collected'), count('captures'), money('refunded'), count('refunds')],
  refunds: [date('period'), count('refunds'), money('refunded'), money('goods_refunded'), count('returns'), money('returned_minor'), count('returned_orders')],
  discounts: [text('name'), count('orders'), money('discounts')],
  carriers: [text('carrier'), count('parcels'), money('cod_collected'), money('settled')],
  customers: [date('period'), count('new_orders'), count('returning_orders')],
  'top-customers': [text('name'), count('orders'), money('total'), money('refunded'), money('net')],
  tax: [date('period'), text('rate'), money('taxable'), money('vat'), money('credit_taxable'), money('credit_vat'), money('net_taxable'), money('net_vat')],
};

/** The column the screen's chart draws. */
export const CHART_COLUMN: Readonly<Record<ReportKind, string>> = {
  sales: 'net', products: 'net', variants: 'net', collections: 'net', payments: 'collected', refunds: 'refunded',
  discounts: 'discounts', carriers: 'cod_collected', customers: 'new_orders', 'top-customers': 'net', tax: 'net_vat',
};

export function parseReportKind(value: unknown): ReportKind | undefined {
  return REPORT_KINDS.find((kind) => kind === value);
}

/** A calendar day, `2026-12-31`. */
export type Day = string;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_MS = 86_400_000;

const toMs = (day: Day): number => Date.parse(`${day}T00:00:00Z`);
export const dayOf = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);
export const addDays = (day: Day, days: number): Day => dayOf(toMs(day) + days * DAY_MS);

/** The store's today in its own zone. */
export function todayIn(now: Date, timeZone: string): Day {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export interface Range {
  readonly from: Day;
  readonly to: Day;
}

/** The range asked, filled in and checked: both days real, in order, at most MAX_RANGE_DAYS long. */
export function rangeOf(from: string | undefined, to: string | undefined, today: Day): Range {
  const end = to ?? today;
  const start = from ?? addDays(end, -(DEFAULT_RANGE_DAYS - 1));
  for (const day of [start, end]) {
    if (!DAY.test(day) || Number.isNaN(toMs(day)) || dayOf(toMs(day)) !== day) throw new AppError('invalid', 'reports.date_invalid');
  }
  const days = (toMs(end) - toMs(start)) / DAY_MS + 1;
  if (days < 1) throw new AppError('invalid', 'reports.range_inverted');
  if (days > MAX_RANGE_DAYS) throw new AppError('invalid', 'reports.range_too_long');
  return { from: start, to: end };
}

/** The same number of days just before the range. */
export function previousRange(range: Range): Range {
  const days = (toMs(range.to) - toMs(range.from)) / DAY_MS + 1;
  return { from: addDays(range.from, -days), to: addDays(range.from, -1) };
}

/** The first day of the period a day belongs to (a week starts on Sunday). */
export function periodStart(day: Day, by: Period): Day {
  if (by === 'day') return day;
  if (by === 'month') return `${day.slice(0, 7)}-01`;
  return addDays(day, -new Date(toMs(day)).getUTCDay());
}

/** Every period that touches the range, oldest first. */
export function periodsOf(range: Range, by: Period): readonly Day[] {
  const periods: Day[] = [];
  for (let day = range.from; day <= range.to; day = addDays(day, 1)) {
    const start = periodStart(day, by);
    if (periods.at(-1) !== start) periods.push(start);
  }
  return periods;
}
