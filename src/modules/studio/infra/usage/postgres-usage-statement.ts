// The account's statement from the one ledger (spec 12.6): every store's rows, read through the
// platform role (which can read all of them and write none), newest first.
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import type { UsageStatementSource } from '../../application/usage/index.ts';
import type { UsageKind } from '../../domain/usage.ts';

function toKind(value: string): UsageKind {
  if (value === 'model' || value === 'image') return value;
  throw new Error(`unknown usage kind ${value}`);
}

export function createPostgresUsageStatement(db: Pick<Database, 'withPlatform'>): UsageStatementSource {
  return {
    rows: (accountId, offset, limit) =>
      db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string; job_id: string; kind: string; cost: string; created_at: Date }>`
          SELECT store_id, job_id, kind, coalesce(cost_micro_usd, estimate_micro_usd)::text AS cost, created_at
          FROM usage_entries WHERE account_id = ${accountId}
          ORDER BY created_at DESC, id DESC OFFSET ${offset} LIMIT ${limit}`.execute(tx);
        return r.rows.map((row) => ({ at: row.created_at, storeId: row.store_id, jobId: row.job_id, kind: toKind(row.kind), costMicroUsd: BigInt(row.cost) }));
      }),
  };
}
