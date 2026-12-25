// What the panel home shows (spec 13.4): the numbers of one store, and the rules that make them mean something.
// Pure code: the shapes, the store's day, and the two thresholds.
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';

/** An order is late for confirmation when it waited longer than the last reminder (spec 14: 1 hour, then 12 hours). */
export const LATE_AFTER_HOURS = 12;
/** A product runs low at or below the threshold the merchant set for it, or at this many when none is set. */
export const LOW_STOCK_DEFAULT = 3;
/** How many low products the home names; the count is always whole. */
export const LOW_STOCK_LISTED = 20;
/** Sales of "the week" are the store's day today and the six before it. */
export const WEEK_DAYS = 7;

/** An order that ended without a sale is not among the orders the home counts. */
export const NOT_A_SALE: readonly string[] = ['rejected', 'expired', 'cancelled'];

/** The time zone of a store's day. A store has no zone of its own, so its currency, which is its country, gives it. */
const ZONES: Readonly<Record<CurrencyCode, string>> = {
  SAR: 'Asia/Riyadh',
  KWD: 'Asia/Kuwait',
  BHD: 'Asia/Bahrain',
  QAR: 'Asia/Qatar',
  AED: 'Asia/Dubai',
  OMR: 'Asia/Muscat',
  EGP: 'Africa/Cairo',
  USD: 'UTC',
};

export function timeZoneOf(currency: CurrencyCode): string {
  return ZONES[currency];
}

export interface Takings {
  /** The total in the currency's smallest unit, as digits (a 64-bit value does not fit a JSON number). */
  readonly minor: string;
  readonly orders: number;
}

/** What a new store still has to do before it sells: each is true once done. The panel home turns them into its «start here» list. */
export interface Setup {
  readonly product: boolean;
  readonly zone: boolean;
  /** A payment arrangement beyond the built-in cash on delivery: the words of a manual payment, or a saved cash fee. */
  readonly payment: boolean;
  readonly published: boolean;
}

export interface LowStockItem {
  readonly variantId: string;
  readonly productId: string;
  readonly productTitleAr: string;
  readonly productTitleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly available: number;
  readonly threshold: number;
}

export interface Overview {
  readonly currency: CurrencyCode;
  readonly timeZone: string;
  readonly lateAfterHours: number;
  readonly awaiting: { readonly count: number; readonly late: number };
  /** The orders made (not the ones that ended without a sale), apart from the money collected in `sales`. */
  readonly orders: { readonly today: Takings; readonly week: Takings };
  readonly sales: { readonly today: Takings; readonly week: Takings };
  readonly setup: Setup;
  readonly lowStock: { readonly count: number; readonly items: readonly LowStockItem[] };
}
