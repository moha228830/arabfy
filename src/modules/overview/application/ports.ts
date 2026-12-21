// What the overview use case needs from the outside, implemented in infra/postgres-overview.ts.
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { LowStockItem, Takings } from '../domain/overview.ts';

export interface OverviewQuery {
  readonly now: Date;
  /** Orders created at or before this are late for confirmation. */
  readonly lateBefore: Date;
  readonly timeZone: string;
  readonly weekDays: number;
  readonly lowStockDefault: number;
  readonly lowStockListed: number;
}

export interface OverviewFacts {
  readonly currency: CurrencyCode;
  readonly awaiting: { readonly count: number; readonly late: number };
  readonly today: Takings;
  readonly week: Takings;
  readonly lowStock: { readonly count: number; readonly items: readonly LowStockItem[] };
}

export interface OverviewRepository {
  /** Every number for ONE store, read in one transaction opened for it (so the store's own rows only). The time zone is chosen by the currency, which only the database knows first: `zoneOf` maps it. */
  read(storeId: string, zoneOf: (currency: CurrencyCode) => string, query: Omit<OverviewQuery, 'timeZone'>): Promise<OverviewFacts & { readonly timeZone: string }>;
}
