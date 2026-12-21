// The plans (spec 14): three, differing in commercial limits only. The numbers are in the database
// (migration 0025, one INSERT, placeholders until the owner decides); the code names none.
export const PLAN_CODES = ['starter', 'growth', 'scale'] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

export function parsePlanCode(value: unknown): PlanCode | undefined {
  return PLAN_CODES.find((code) => code === value);
}

/** Every limit; `null` is unlimited. */
export interface PlanLimits {
  /** Orders in one cycle. Past it the shopper's order still succeeds. */
  readonly orders: number | null;
  readonly stores: number | null;
  readonly products: number | null;
  readonly staff: number | null;
  /** The account's monthly AI credit, in micro-dollars (1 USD = 1_000_000). */
  readonly aiMonthlyMicroUsd: number | null;
  readonly storageBytes: number | null;
}

export interface PlanView {
  readonly code: PlanCode;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly limits: PlanLimits;
}

export interface OrderUsage {
  readonly used: number;
  readonly allowance: number | null;
  /** Orders taken after the allowance was used up, this cycle. */
  readonly overage: number;
  readonly cycleStart: Date;
  readonly cycleEnd: Date;
  /** The thresholds the merchant was already alerted at this cycle. */
  readonly alerted: readonly (80 | 100)[];
}

export interface UsageView {
  readonly orders: OrderUsage;
  readonly products: number;
  readonly staff: number;
  /** Live stores the owner of this store has. */
  readonly stores: number;
  readonly storageBytes: number;
}

/** The owner account's AI credit for the calendar month (UTC), from the cost ledger. Micro-dollars, 1 USD = 1_000_000. */
export interface AiCredit {
  readonly usedMicroUsd: number;
  /** The account's monthly limit: the admin's own for the account, else the plan's; null when neither says. */
  readonly limitMicroUsd: number | null;
  readonly monthStart: Date;
  readonly monthEnd: Date;
}

export interface PlanOverview {
  readonly plan: PlanView;
  readonly usage: UsageView;
  readonly ai: AiCredit;
  /** When the owner asked for a better plan and the platform has not closed the request yet; null when no request is open. */
  readonly upgradeRequestedAt: Date | null;
}
