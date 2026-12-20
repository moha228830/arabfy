// What an account sees of its AI balance (spec 13.3: «رصيد الذكاء الشهري من الباقة»): the monthly
// cap less what the ledger counts for the month, and the ledger rows themselves as a statement.
// Both come from the one ledger (spec 12.6); nothing is kept apart for the page.
import type { UsageKind } from '../../domain/usage.ts';
import { monthStartUtc } from './caps.ts';
import type { CapDeps } from './ports.ts';

export interface StatementRow {
  readonly at: Date;
  readonly storeId: string;
  readonly jobId: string;
  readonly kind: UsageKind;
  readonly costMicroUsd: bigint;
}

/** The account's ledger rows over every store, newest first. */
export interface UsageStatementSource {
  rows(accountId: string, offset: number, limit: number): Promise<readonly StatementRow[]>;
}

export interface Balance {
  readonly capMicroUsd: bigint;
  readonly spentMicroUsd: bigint;
  /** The cap less the spending, never below zero. */
  readonly leftMicroUsd: bigint;
}

export async function balanceOf(deps: CapDeps, accountId: string, now: Date): Promise<Balance> {
  const capMicroUsd = (await deps.limits.accountMonthly(accountId)) ?? deps.defaults.accountMonthlyMicroUsd;
  const spentMicroUsd = await deps.spend.forAccountSince(accountId, monthStartUtc(now));
  return { capMicroUsd, spentMicroUsd, leftMicroUsd: spentMicroUsd >= capMicroUsd ? 0n : capMicroUsd - spentMicroUsd };
}

export const STATEMENT_PAGE = 20;

export interface StatementPage {
  readonly rows: readonly StatementRow[];
  /** Where the next page starts, or undefined when this one is the last. */
  readonly next: number | undefined;
}

/** `before` is a position in the account's ledger (newest first), as the page hands it back. */
export async function statementPage(source: UsageStatementSource, accountId: string, before: number, limit = STATEMENT_PAGE): Promise<StatementPage> {
  const offset = Math.max(0, Math.trunc(before));
  const rows = await source.rows(accountId, offset, limit + 1);
  const more = rows.length > limit;
  return { rows: more ? rows.slice(0, limit) : rows, next: more ? offset + limit : undefined };
}
