// The usage ledger on Postgres. This file holds the ONLY writes to usage_entries
// (spec §12.6: one table, one function): `open` inserts a pending row, `settle`
// and `settleStale` settle one. The database allows nothing else: the app role
// can neither delete a row nor change one that is no longer pending.
//
// Reads that add up across stores (an account's month, the platform's day) use the
// platform role through withPlatform, which can read every store's rows through
// its policy and can write none.
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import { newId } from '../../../../kernel/ids.ts';
import type {
  ModelRequestCounter,
  SettleUsageInput,
  StaleEntry,
  UsageLedger,
  UsageRef,
  UsageSpend,
} from '../../application/usage/index.ts';
import type { UsageKind } from '../../domain/usage.ts';

export type PostgresUsage = UsageLedger & UsageSpend & ModelRequestCounter;

const COUNTED = sql`coalesce(cost_micro_usd, estimate_micro_usd)`;

function toUsageKind(value: string): UsageKind {
  if (value === 'model' || value === 'image') return value;
  throw new Error(`unknown usage kind ${value}`);
}

export function createPostgresUsage(db: Pick<Database, 'withStore' | 'withPlatform'>): PostgresUsage {
  async function settleOne(ref: UsageRef, input: SettleUsageInput): Promise<boolean> {
    return db.withStore(ref.storeId, async (tx) => {
      const result = await sql`
        UPDATE usage_entries
        SET status = ${input.status}, cost_micro_usd = ${input.costMicroUsd.toString()}::bigint,
            provider_id = ${input.providerId ?? null}, error_kind = ${input.errorKind ?? null},
            settled_at = ${input.settledAt}
        WHERE store_id = ${ref.storeId} AND id = ${ref.id} AND status = 'pending'`.execute(tx);
      return (result.numAffectedRows ?? 0n) === 1n;
    });
  }

  return {
    async open(input) {
      const id = newId();
      await db.withStore(input.storeId, async (tx) => {
        await sql`
          INSERT INTO usage_entries (store_id, id, job_id, account_id, kind, estimate_micro_usd, model, created_at)
          VALUES (${input.storeId}, ${id}, ${input.jobId}, ${input.accountId}, ${input.kind},
                  ${input.estimateMicroUsd.toString()}::bigint, ${input.model ?? null}, ${input.createdAt})`.execute(tx);
      });
      return { storeId: input.storeId, id };
    },

    settle: settleOne,

    async settleStale(createdBefore, settledAt) {
      const due = await db.withPlatform(async (tx) => {
        const r = await sql<{
          store_id: string;
          id: string;
          job_id: string;
          kind: string;
          estimate_micro_usd: string;
          created_at: Date;
        }>`
          SELECT store_id, id, job_id, kind, estimate_micro_usd::text AS estimate_micro_usd, created_at
          FROM usage_entries
          WHERE status = 'pending' AND created_at <= ${createdBefore}
          ORDER BY created_at`.execute(tx);
        return r.rows;
      });
      const settled: StaleEntry[] = [];
      for (const row of due) {
        const estimate = BigInt(row.estimate_micro_usd);
        const done = await settleOne(
          { storeId: row.store_id, id: row.id },
          { status: 'estimated', costMicroUsd: estimate, settledAt },
        );
        if (done) {
          settled.push({
            storeId: row.store_id,
            id: row.id,
            jobId: row.job_id,
            kind: toUsageKind(row.kind),
            estimateMicroUsd: estimate,
            createdAt: row.created_at,
          });
        }
      }
      return settled;
    },

    async forJob(storeId, jobId) {
      return db.withStore(storeId, async (tx) => {
        const r = await sql<{ total: string }>`
          SELECT coalesce(sum(${COUNTED}), 0)::text AS total
          FROM usage_entries WHERE store_id = ${storeId} AND job_id = ${jobId}`.execute(tx);
        return BigInt(r.rows[0]?.total ?? '0');
      });
    },

    async forAccountSince(accountId, since) {
      return db.withPlatform(async (tx) => {
        const r = await sql<{ total: string }>`
          SELECT coalesce(sum(${COUNTED}), 0)::text AS total
          FROM usage_entries WHERE account_id = ${accountId} AND created_at >= ${since}`.execute(tx);
        return BigInt(r.rows[0]?.total ?? '0');
      });
    },

    async forPlatformSince(since) {
      return db.withPlatform(async (tx) => {
        const r = await sql<{ total: string }>`
          SELECT coalesce(sum(${COUNTED}), 0)::text AS total
          FROM usage_entries WHERE created_at >= ${since}`.execute(tx);
        return BigInt(r.rows[0]?.total ?? '0');
      });
    },

    async countForJob(storeId, jobId) {
      return db.withStore(storeId, async (tx) => {
        const r = await sql<{ n: string }>`
          SELECT count(*)::text AS n FROM usage_entries
          WHERE store_id = ${storeId} AND job_id = ${jobId} AND kind = 'model'`.execute(tx);
        return Number(r.rows[0]?.n ?? '0');
      });
    },
  };
}
