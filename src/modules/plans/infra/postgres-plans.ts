// PlansRepository on Postgres. The plan tables are PLATFORM tables (no store_id, no row level security):
// an account has a plan before it has a store. They are read through the SECURITY DEFINER function
// plan_of_store (migration 0025), which answers only for the store the transaction was opened for, and
// written, by the platform admin's use case, in a transaction under the reserved all-zero scope the
// identity module uses for the same reason: it names no real store, so a tenant table touched by mistake
// from there matches no row.
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { PlansRepository } from '../application/ports.ts';
import { parsePlanCode, type AiCredit, type PlanLimits, type PlanOverview, type PlanView } from '../domain/plans.ts';

const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';
const DAY_MS = 24 * 60 * 60 * 1000;

interface PlanRow {
  readonly code: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly max_orders: number | null;
  readonly max_stores: number | null;
  readonly max_products: number | null;
  readonly max_staff: number | null;
  readonly ai_monthly_micro_usd: string | null;
  readonly storage_bytes: string | null;
}

const PLAN_COLUMNS = sql`code, name_ar, name_en, max_orders, max_stores, max_products, max_staff, ai_monthly_micro_usd::text AS ai_monthly_micro_usd, storage_bytes::text AS storage_bytes`;

/** The overview before the credit is added (read inside the store's transaction), with the owner it was read for. */
type Draft = Omit<PlanOverview, 'ai'> & { readonly owner: string | null };

const orNull = (value: string | null): number | null => (value === null ? null : Number(value));

function toPlan(row: PlanRow): PlanView {
  const code = parsePlanCode(row.code);
  if (code === undefined) throw new AppError('internal', 'plan.unreadable_row');
  const limits: PlanLimits = {
    orders: row.max_orders,
    stores: row.max_stores,
    products: row.max_products,
    staff: row.max_staff,
    aiMonthlyMicroUsd: orNull(row.ai_monthly_micro_usd),
    storageBytes: orNull(row.storage_bytes),
  };
  return { code, nameAr: row.name_ar, nameEn: row.name_en, limits };
}

export function createPostgresPlans(db: Pick<Database, 'withStore' | 'withPlatform'>): PlansRepository {
  return {
    plans: () =>
      db.withStore(PLATFORM_SCOPE, async (tx) => (await sql<PlanRow>`SELECT ${PLAN_COLUMNS} FROM plans ORDER BY position`.execute(tx)).rows.map(toPlan)),

    async overviewOf(storeId, at) {
      const found = await db.withStore<Draft | undefined>(storeId, async (tx) => {
        const own = (await sql<{ code: string; anchor: Date; stores: string }>`SELECT o_code AS code, o_anchor AS anchor, o_owner_stores::text AS stores FROM plan_of_store(${storeId}::uuid)`.execute(tx)).rows[0];
        if (own === undefined) return undefined;
        const plan = (await sql<PlanRow>`SELECT ${PLAN_COLUMNS} FROM plans WHERE code = ${own.code}`.execute(tx)).rows[0];
        if (plan === undefined) throw new AppError('internal', 'plan.unreadable_row');
        const cycles = (
          await sql<{ start: Date; finish: Date }>`
            SELECT s.start, plan_cycle_start(${own.anchor}::timestamptz, s.start + ${32 * DAY_MS} * interval '1 millisecond') AS finish
              FROM (SELECT plan_cycle_start(${own.anchor}::timestamptz, ${at}::timestamptz) AS start) AS s`.execute(tx)
        ).rows[0];
        if (cycles === undefined) throw new AppError('internal', 'plan.unreadable_row');
        const counted = (await sql<{ used: number; overage: number }>`
          SELECT orders_count AS used, overage_count AS overage FROM order_allowance_cycles WHERE store_id = ${storeId} AND cycle_start = ${cycles.start}::timestamptz`.execute(tx)).rows[0];
        const alerted = (await sql<{ threshold: number }>`
          SELECT threshold FROM order_allowance_alerts WHERE store_id = ${storeId} AND cycle_start = ${cycles.start}::timestamptz ORDER BY threshold`.execute(tx)).rows;
        const totals = (
          await sql<{ products: string; staff: string; storage: string }>`
            SELECT (SELECT count(*) FROM catalog_products WHERE store_id = ${storeId})::text AS products,
                   (SELECT count(*) FROM store_members WHERE store_id = ${storeId} AND role = 'staff')::text AS staff,
                   (SELECT coalesce(sum(byte_size), 0) FROM media_objects WHERE store_id = ${storeId})::text AS storage`.execute(tx)
        ).rows[0];
        const view = toPlan(plan);
        const owner = (await sql<{ owner: string | null }>`SELECT owner_account_id AS owner FROM current_store()`.execute(tx)).rows[0]?.owner ?? null;
        const open = owner === null ? undefined : (await sql<{ created_at: Date }>`
          SELECT created_at FROM service_requests WHERE account_id = ${owner}::uuid AND kind = 'plan-upgrade' AND status <> 'closed'`.execute(tx)).rows[0];
        return {
          owner,
          upgradeRequestedAt: open?.created_at ?? null,
          plan: view,
          usage: {
            orders: {
              used: counted?.used ?? 0,
              allowance: view.limits.orders,
              overage: counted?.overage ?? 0,
              cycleStart: cycles.start,
              cycleEnd: cycles.finish,
              alerted: alerted.flatMap((a) => (a.threshold === 80 || a.threshold === 100 ? [a.threshold] : [])),
            },
            products: Number(totals?.products ?? 0),
            staff: Number(totals?.staff ?? 0),
            stores: Number(own.stores),
            storageBytes: Number(totals?.storage ?? 0),
          },
        };
      });
      if (found === undefined) return undefined;
      const { owner, ...rest } = found;
      return { ...rest, ai: await creditOf(db, owner, found.plan.limits.aiMonthlyMicroUsd, at) };
    },

    requestUpgrade: ({ storeId, accountId, id, at }) =>
      db.withStore(storeId, async (tx) => {
        const store = (await sql<{ name: string }>`SELECT name FROM current_store()`.execute(tx)).rows[0];
        const account = (await sql<{ email: string }>`SELECT email FROM accounts WHERE id = ${accountId}::uuid`.execute(tx)).rows[0];
        const plan = (await sql<{ code: string }>`SELECT o_code AS code FROM plan_of_store(${storeId}::uuid)`.execute(tx)).rows[0];
        if (store === undefined || account === undefined) throw new AppError('not_found', 'store.not_found');
        // The text the platform team reads in its queue: who, from which store, on which plan. No phone: the address is the way back.
        const need = `طلب ترقية الباقة. الباقة الحالية: ${plan?.code ?? '-'}. المتجر: ${store.name}. البريد: ${account.email}`;
        const source = createHash('sha256').update(`arabfy.plan-upgrade|${accountId}`).digest('hex');
        const made = await sql`
          INSERT INTO service_requests (id, kind, status, account_id, source, name, phone, need, created_at, updated_at)
          VALUES (${id}::uuid, 'plan-upgrade', 'pending', ${accountId}::uuid, ${source}, ${store.name}, NULL, ${need}, ${at}::timestamptz, ${at}::timestamptz)
          ON CONFLICT (account_id) WHERE kind = 'plan-upgrade' AND status <> 'closed' DO NOTHING`.execute(tx);
        return Number(made.numAffectedRows ?? 0) === 1 ? 'created' : 'exists';
      }),

    setPlan: ({ accountId, plan, by, at }) =>
      db.withStore(PLATFORM_SCOPE, async (tx) => {
        const account = (await sql<{ created_at: Date }>`SELECT created_at FROM accounts WHERE id = ${accountId}::uuid`.execute(tx)).rows[0];
        if (account === undefined) return 'account_not_found';
        // The anchor of the cycles is the account's first day on a plan, so a change never moves it.
        await sql`
          INSERT INTO account_plans (account_id, plan_code, started_at, changed_at, changed_by)
          VALUES (${accountId}::uuid, ${plan}, ${account.created_at}::timestamptz, ${at}::timestamptz, ${by}::uuid)
          ON CONFLICT (account_id) DO UPDATE SET plan_code = EXCLUDED.plan_code, changed_at = EXCLUDED.changed_at, changed_by = EXCLUDED.changed_by`.execute(tx);
        // The monthly AI credit follows the plan (migration 0006: "from its plan"); an unlimited plan leaves the configured default.
        await sql`
          INSERT INTO usage_limits (id, kind, account_id, limit_micro_usd, updated_at)
          SELECT gen_random_uuid(), 'account_monthly', ${accountId}::uuid, p.ai_monthly_micro_usd, ${at}::timestamptz FROM plans p
           WHERE p.code = ${plan} AND p.ai_monthly_micro_usd IS NOT NULL
          ON CONFLICT (account_id) WHERE kind = 'account_monthly' DO UPDATE SET limit_micro_usd = EXCLUDED.limit_micro_usd, updated_at = EXCLUDED.updated_at`.execute(tx);
        return 'ok';
      }),
  };
}

/** The calendar month (UTC) the credit is counted in, like the studio's cap (`monthStartUtc`). */
function monthOf(at: Date): { readonly start: Date; readonly end: Date } {
  return { start: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)), end: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)) };
}

/**
 * What the owner's account spent on the model this month, a pending row at its estimate (the ledger's own count),
 * over every store of the account, and the limit the account has: the admin's own for it, else its plan's. The
 * ledger is read through the platform role, which sees every store's rows and writes none.
 */
async function creditOf(db: Pick<Database, 'withPlatform'>, owner: string | null, planLimit: number | null, at: Date): Promise<AiCredit> {
  const { start, end } = monthOf(at);
  if (owner === null) return { usedMicroUsd: 0, limitMicroUsd: planLimit, monthStart: start, monthEnd: end };
  return db.withPlatform(async (tx) => {
    const spent = await sql<{ total: string }>`
      SELECT coalesce(sum(coalesce(cost_micro_usd, estimate_micro_usd)), 0)::text AS total
        FROM usage_entries WHERE account_id = ${owner}::uuid AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz`.execute(tx);
    const own = await sql<{ limit_micro_usd: string }>`
      SELECT limit_micro_usd::text AS limit_micro_usd FROM usage_limits WHERE kind = 'account_monthly' AND account_id = ${owner}::uuid`.execute(tx);
    const set = own.rows[0];
    return { usedMicroUsd: Number(spent.rows[0]?.total ?? '0'), limitMicroUsd: set === undefined ? planLimit : Number(set.limit_micro_usd), monthStart: start, monthEnd: end };
  });
}
