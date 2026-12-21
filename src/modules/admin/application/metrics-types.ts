// What the admin's metrics screen shows (spec 13.5, 18). Counts, ids, store names and currency codes: nothing
// that names a shopper. Money is minor units as text, one currency at a time.
export interface StoreCounts {
  readonly active: number;
  readonly pendingReview: number;
  readonly suspended: number;
  readonly newLast7: number;
  readonly newLast30: number;
}

/** One UTC day of one currency: the orders placed and their value. */
export interface DayTotal {
  readonly day: string;
  readonly currency: string;
  readonly orders: number;
  readonly totalMinor: string;
}

export interface CurrencyTotal {
  readonly currency: string;
  readonly orders: number;
  readonly totalMinor: string;
}

export interface NearAllowance {
  readonly storeId: string;
  readonly storeName: string;
  readonly used: number;
  readonly allowance: number;
  /** Whole percent of the allowance used; above 100 is over it. */
  readonly percent: number;
}

export interface BuildSuccess {
  readonly ratePermille: number | undefined;
  readonly sample: number;
  readonly firing: boolean;
}

/** The part of the screen the database answers. */
export interface MetricsRead {
  readonly stores: StoreCounts;
  readonly daily: readonly DayTotal[];
  readonly nearAllowance: readonly NearAllowance[];
  readonly buildSuccess: BuildSuccess;
}

export interface AiSpend {
  readonly todayMicroUsd: string;
  /** The cut-off in force: the admin's, or the server's default. */
  readonly capMicroUsd: string;
  readonly capIsDefault: boolean;
}

export interface PlatformMetrics extends MetricsRead {
  /** The 30 days summed, one row per currency: two currencies are never added. */
  readonly totals: readonly CurrencyTotal[];
  readonly ai: AiSpend;
  readonly generatedAt: Date;
}
