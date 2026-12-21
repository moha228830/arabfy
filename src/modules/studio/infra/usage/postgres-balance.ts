// The AI balance of an account in ONE round trip (audit 26): its monthly credit and what the ledger counts for the
// month, read together. The page asks for it on every load; `balanceOf` (the same rule, over the two ports) asked
// the database twice, in two transactions.
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import { monthStartUtc } from '../../application/usage/caps.ts';
import type { Balance } from '../../application/usage/index.ts';
import type { CostCaps } from '../../domain/usage.ts';
import { monthlyCapSql } from './postgres-usage-limits.ts';

export function createPostgresBalance(db: Pick<Database, 'withPlatform'>, defaults: CostCaps, options: { readonly planCredit: boolean }): (accountId: string, now: Date) => Promise<Balance> {
  return (accountId, now) =>
    db.withPlatform(async (tx) => {
      const r = await sql<{ cap: string | null; spent: string }>`
        SELECT ${monthlyCapSql(accountId, options)} AS cap,
               (SELECT coalesce(sum(coalesce(cost_micro_usd, estimate_micro_usd)), 0)::text
                  FROM usage_entries WHERE account_id = ${accountId}::uuid AND created_at >= ${monthStartUtc(now)}) AS spent`.execute(tx);
      const row = r.rows[0];
      const capMicroUsd = row?.cap === null || row?.cap === undefined ? defaults.accountMonthlyMicroUsd : BigInt(row.cap);
      const spentMicroUsd = BigInt(row?.spent ?? '0');
      return { capMicroUsd, spentMicroUsd, leftMicroUsd: spentMicroUsd >= capMicroUsd ? 0n : capMicroUsd - spentMicroUsd };
    });
}
