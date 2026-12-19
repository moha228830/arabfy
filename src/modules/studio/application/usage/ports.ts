// What the usage ledger and the cost caps need from the outside (spec §12.6).
// The ledger is ONE table written through ONE implementation of UsageLedger;
// every other reader or writer of usage goes through these ports.
import type { CostCaps, UsageKind, UsageStatus } from '../../domain/usage.ts';

/** Identifies one ledger row: rows live in a store, so the store is part of the key. */
export interface UsageRef {
  readonly storeId: string;
  readonly id: string;
}

export interface OpenUsageInput {
  readonly storeId: string;
  readonly jobId: string;
  readonly accountId: string;
  readonly kind: UsageKind;
  /** What the row counts for while pending, and what an estimated row settles at. */
  readonly estimateMicroUsd: bigint;
  readonly model?: string;
  readonly createdAt: Date;
}

export type FailureKind = 'rate_limited' | 'unavailable' | 'bad_request' | 'auth' | 'timeout' | 'unknown';

export interface SettleUsageInput {
  /** `settled`: the provider reported the cost. `estimated`: it did not, the estimate stands. */
  readonly status: Exclude<UsageStatus, 'pending'>;
  readonly costMicroUsd: bigint;
  readonly providerId?: string;
  readonly errorKind?: FailureKind;
  readonly settledAt: Date;
}

export interface StaleEntry extends UsageRef {
  readonly jobId: string;
  readonly kind: UsageKind;
  readonly estimateMicroUsd: bigint;
  readonly createdAt: Date;
}

export interface UsageLedger {
  /** Writes a `pending` row and returns its id. */
  open(input: OpenUsageInput): Promise<UsageRef>;
  /** pending -> settled | estimated. A row that is not pending is left alone and `false` is returned. */
  settle(ref: UsageRef, input: SettleUsageInput): Promise<boolean>;
  /** Settles every pending row created at or before `createdBefore` as `estimated`; returns the rows it settled. */
  settleStale(createdBefore: Date, settledAt: Date): Promise<readonly StaleEntry[]>;
}

/** What has been spent, counting a pending row at its estimate. Always integers of micro-USD. */
export interface UsageSpend {
  forJob(storeId: string, jobId: string): Promise<bigint>;
  /** All stores of the account, since `since` (inclusive). */
  forAccountSince(accountId: string, since: Date): Promise<bigint>;
  /** Every account, since `since` (inclusive). */
  forPlatformSince(since: Date): Promise<bigint>;
}

/** The limits an admin set; absent, the configured default stands. */
export interface UsageLimits {
  accountMonthly(accountId: string): Promise<bigint | undefined>;
  platformDaily(): Promise<bigint | undefined>;
}

/** How many model requests a job has made so far (rows of kind `model`, whatever their outcome). */
export interface ModelRequestCounter {
  countForJob(storeId: string, jobId: string): Promise<number>;
}

export interface CapDeps {
  readonly spend: UsageSpend;
  readonly limits: UsageLimits;
  readonly defaults: CostCaps;
}

/**
 * Runs `fn` while holding the account's reservation lock (and the platform's, taken
 * second, always in that order). Check-and-reserve done inside it cannot interleave
 * with another request of the same account, so a cap that fits N estimates admits
 * exactly N. The lock is released when `fn` settles, however it ends.
 */
export interface ReservationLock {
  withAccount<T>(accountId: string, fn: () => Promise<T>): Promise<T>;
}
