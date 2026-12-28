import type { CommissionStatus } from './commission.ts';

export interface AffiliateView {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly email: string;
  readonly code: string;
  readonly ratePercent: string;
  readonly enabled: boolean;
  readonly hasPage: boolean;
  readonly createdAt: Date;
}

export interface Totals {
  readonly pendingMinor: string;
  readonly payableMinor: string;
  readonly paidMinor: string;
}

export interface AffiliateSummary extends AffiliateView, Totals {
  readonly orders: number;
  readonly clicks: number;
}

export interface CommissionLine {
  readonly orderId: string;
  readonly orderNumber: number;
  readonly placedAt: Date;
  readonly amountMinor: string;
  readonly commissionMinor: string;
  readonly paidMinor: string;
  readonly dueMinor: string;
  readonly status: CommissionStatus;
  readonly selfReferral: boolean;
}

export interface Payout {
  readonly id: string;
  readonly reference: string;
  readonly paidOn: string;
  readonly amountMinor: string;
  readonly currency: string;
}

export interface Statement extends Totals {
  readonly affiliate: AffiliateView;
  readonly currency: string;
  readonly lines: readonly CommissionLine[];
  readonly payouts: readonly Payout[];
}

/** The affiliate's own page: counts, orders by number and date and money, and no shopper data at all. */
export interface PublicStatement extends Totals {
  readonly name: string;
  readonly storeName: string;
  readonly currency: string;
  readonly code: string;
  readonly clicks: number;
  readonly orders: readonly { readonly number: number; readonly date: Date; readonly amountMinor: string; readonly commissionMinor: string; readonly status: CommissionStatus }[];
}

export interface AffiliateSettings {
  readonly cookieDays: number;
  readonly returnWindowDays: number;
}

export const DEFAULT_AFFILIATE_SETTINGS: AffiliateSettings = { cookieDays: 30, returnWindowDays: 0 };
