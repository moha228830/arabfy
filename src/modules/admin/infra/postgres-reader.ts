// The admin's read side (spec 13.5): what the platform role can read across stores. It never
// writes. Every table named here has a policy or a grant for that role in the migration that made
// it; the orders table is deliberately not one of them, because an order says who the shopper is.
import { sql, type RawBuilder } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { STORE_STATUSES, type StoreStatus } from '../../stores/index.ts';
import type { AdminReader, AuditRow, RequestRow, RequestStatus, StoreRow } from '../application/ports.ts';

const LIKE_ESCAPE = /[\\%_]/gu;

function requestStatus(value: string): RequestStatus {
  return value === 'replied' || value === 'closed' ? value : 'pending';
}

function details(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

interface StoreRowSql {
  id: string;
  name: string;
  subdomain: string;
  status: string;
  owner_email: string | null;
  created_at: Date;
  status_changed_at: Date;
}

function storeRow(row: StoreRowSql): StoreRow {
  const status: StoreStatus | undefined = STORE_STATUSES.find((s) => s === row.status);
  if (status === undefined) throw new Error('a store has a status nobody knows');
  return {
    id: row.id,
    name: row.name,
    subdomain: row.subdomain,
    status,
    ownerEmail: row.owner_email ?? undefined,
    createdAt: row.created_at,
    statusChangedAt: row.status_changed_at,
  };
}

const STORE_COLUMNS = sql`s.id, s.name, s.subdomain, s.status, a.email AS owner_email, s.created_at, s.status_changed_at`;

function where(parts: readonly RawBuilder<unknown>[]): RawBuilder<unknown> {
  return parts.length === 0 ? sql`` : sql`WHERE ${sql.join(parts, sql` AND `)}`;
}

export function createPostgresReader(db: Pick<Database, 'withPlatform'>): AdminReader {
  return {
    searchStores: (query) =>
      db.withPlatform(async (tx) => {
        const filters: RawBuilder<unknown>[] = [];
        if (query.status !== undefined) filters.push(sql`s.status = ${query.status}`);
        if (query.q !== undefined) {
          const like = `%${query.q.replaceAll(LIKE_ESCAPE, (c) => `\\${c}`)}%`;
          filters.push(sql`(s.name ILIKE ${like} OR s.subdomain ILIKE ${like} OR a.email ILIKE ${like})`);
        }
        const from = sql`FROM stores s LEFT JOIN accounts a ON a.id = s.owner_account_id ${where(filters)}`;
        const total = await sql<{ n: string }>`SELECT count(*) AS n ${from}`.execute(tx);
        const rows = await sql<StoreRowSql>`
          SELECT ${STORE_COLUMNS} ${from} ORDER BY s.created_at DESC, s.id DESC LIMIT ${query.limit} OFFSET ${query.offset}`.execute(tx);
        return { items: rows.rows.map(storeRow), total: Number(total.rows[0]?.n ?? 0) };
      }),

    storeDetail: (storeId) =>
      db.withPlatform(async (tx) => {
        const r = await sql<
          StoreRowSql & { approved_at: Date | null; suspended_at: Date | null; closed_at: Date | null; confirmed: boolean | null; members: string; jobs: string; reason: string | null }
        >`
          SELECT ${STORE_COLUMNS}, s.approved_at, s.suspended_at, s.closed_at, (a.email_confirmed_at IS NOT NULL) AS confirmed,
                 (SELECT count(*) FROM store_members m WHERE m.store_id = s.id)::text AS members,
                 (SELECT count(*) FROM build_jobs j WHERE j.store_id = s.id)::text AS jobs,
                 (SELECT l.details ->> 'reason' FROM audit_log l WHERE l.store_id = s.id AND l.action = 'store.suspended' ORDER BY l.created_at DESC, l.id DESC LIMIT 1) AS reason
            FROM stores s LEFT JOIN accounts a ON a.id = s.owner_account_id WHERE s.id = ${storeId}`.execute(tx);
        const row = r.rows[0];
        if (row === undefined) return undefined;
        return {
          ...storeRow(row),
          approvedAt: row.approved_at ?? undefined,
          suspendedAt: row.suspended_at ?? undefined,
          closedAt: row.closed_at ?? undefined,
          ownerEmailConfirmed: row.confirmed === true,
          members: Number(row.members),
          jobs: Number(row.jobs),
          suspensionReason: row.suspended_at === null ? undefined : (row.reason ?? undefined),
        };
      }),

    serviceRequests: (query) =>
      db.withPlatform(async (tx) => {
        const filter = query.status === undefined ? sql`` : sql`WHERE status = ${query.status}`;
        const total = await sql<{ n: string }>`SELECT count(*) AS n FROM service_requests ${filter}`.execute(tx);
        const rows = await sql<{ id: string; kind: string; status: string; name: string | null; phone: string; need: string; created_at: Date }>`
          SELECT id, kind, status, name, phone, need, created_at FROM service_requests ${filter}
           ORDER BY (status = 'pending') DESC, created_at DESC, id DESC LIMIT ${query.limit} OFFSET ${query.offset}`.execute(tx);
        const items: RequestRow[] = rows.rows.map((r) => ({ id: r.id, kind: r.kind, status: requestStatus(r.status), name: r.name ?? undefined, phone: r.phone, need: r.need, createdAt: r.created_at }));
        return { items, total: Number(total.rows[0]?.n ?? 0) };
      }),

    jobs: (query) =>
      db.withPlatform(async (tx) => {
        const filters: RawBuilder<unknown>[] = [];
        if (query.state !== undefined) filters.push(sql`j.state = ${query.state}`);
        if (query.storeId !== undefined) filters.push(sql`j.store_id = ${query.storeId}`);
        const from = sql`FROM build_jobs j JOIN stores s ON s.id = j.store_id ${where(filters)}`;
        const total = await sql<{ n: string }>`SELECT count(*) AS n ${from}`.execute(tx);
        const rows = await sql<{ store_id: string; name: string; id: string; kind: string; state: string; failure_reason: string | null; model_requests: number; created_at: Date; cost: string }>`
          SELECT j.store_id, s.name, j.id, j.kind, j.state, j.failure_reason, j.model_requests, j.created_at,
                 coalesce((SELECT sum(coalesce(u.cost_micro_usd, u.estimate_micro_usd)) FROM usage_entries u WHERE u.store_id = j.store_id AND u.job_id = j.id), 0)::text AS cost
            ${from} ORDER BY j.created_at DESC, j.id DESC LIMIT ${query.limit} OFFSET ${query.offset}`.execute(tx);
        return {
          items: rows.rows.map((r) => ({
            storeId: r.store_id,
            storeName: r.name,
            id: r.id,
            kind: r.kind,
            state: r.state,
            failureReason: r.failure_reason ?? undefined,
            modelRequests: r.model_requests,
            createdAt: r.created_at,
            costMicroUsd: r.cost,
          })),
          total: Number(total.rows[0]?.n ?? 0),
        };
      }),

    usage: (now) =>
      db.withPlatform(async (tx) => {
        const day = sql`(date_trunc('day', ${now}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
        const month = sql`(date_trunc('month', ${now}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
        const today = await sql<{ micro: string }>`
          SELECT coalesce(sum(coalesce(cost_micro_usd, estimate_micro_usd)), 0)::text AS micro FROM usage_entries WHERE created_at >= ${day}`.execute(tx);
        const limit = await sql<{ micro: string }>`SELECT limit_micro_usd::text AS micro FROM usage_limits WHERE kind = 'platform_daily'`.execute(tx);
        const states = await sql<{ state: string; n: string }>`SELECT state, count(*)::text AS n FROM build_jobs WHERE created_at >= ${month} GROUP BY state`.execute(tx);
        const top = await sql<{ account_id: string; micro: string }>`
          SELECT account_id, sum(coalesce(cost_micro_usd, estimate_micro_usd))::text AS micro FROM usage_entries WHERE created_at >= ${month}
           GROUP BY account_id ORDER BY sum(coalesce(cost_micro_usd, estimate_micro_usd)) DESC, account_id LIMIT 5`.execute(tx);
        return {
          todayMicroUsd: today.rows[0]?.micro ?? '0',
          dailyLimitMicroUsd: limit.rows[0]?.micro,
          byStatus: Object.fromEntries(states.rows.map((r) => [r.state, Number(r.n)])),
          topAccounts: top.rows.map((r) => ({ accountId: r.account_id, microUsd: r.micro })),
        };
      }),

    audit: (query) =>
      db.withPlatform(async (tx) => {
        const filters: RawBuilder<unknown>[] = [];
        if (query.storeId !== undefined) filters.push(sql`store_id = ${query.storeId}`);
        if (query.action !== undefined) filters.push(sql`action ILIKE ${`${query.action.replaceAll(LIKE_ESCAPE, (c) => `\\${c}`)}%`}`);
        if (query.actorKind !== undefined) filters.push(sql`actor_kind = ${query.actorKind}`);
        const merged = sql`
          WITH merged AS (
            SELECT 'store' AS source, id, store_id, actor_kind, actor_id, action, outcome, details, created_at FROM audit_log
            UNION ALL
            SELECT 'platform', id, NULL::uuid, actor_kind, actor_id, action, outcome, jsonb_build_object('status', status), created_at FROM account_audit_log
          )`;
        const total = await sql<{ n: string }>`${merged} SELECT count(*) AS n FROM merged ${where(filters)}`.execute(tx);
        const rows = await sql<{ source: 'store' | 'platform'; id: string; store_id: string | null; actor_kind: string | null; actor_id: string | null; action: string; outcome: string | null; details: unknown; created_at: Date }>`
          ${merged} SELECT * FROM merged ${where(filters)} ORDER BY created_at DESC, id DESC LIMIT ${query.limit} OFFSET ${query.offset}`.execute(tx);
        const items: AuditRow[] = rows.rows.map((r) => ({
          source: r.source,
          id: r.id,
          storeId: r.store_id ?? undefined,
          actorKind: r.actor_kind ?? undefined,
          actorId: r.actor_id ?? undefined,
          action: r.action,
          outcome: r.outcome ?? undefined,
          details: details(r.details),
          createdAt: r.created_at,
        }));
        return { items, total: Number(total.rows[0]?.n ?? 0) };
      }),

    health: (now) =>
      db.withPlatform(async (tx) => {
        await sql`SELECT 1`.execute(tx);
        const outbox = await sql<{ pending: string; dead: string; oldest: number | null }>`
          SELECT count(*) FILTER (WHERE done_at IS NULL AND dead_at IS NULL)::text AS pending,
                 count(*) FILTER (WHERE dead_at IS NOT NULL)::text AS dead,
                 extract(epoch FROM (${now}::timestamptz - min(created_at) FILTER (WHERE done_at IS NULL AND dead_at IS NULL)))::float8 AS oldest
            FROM outbox_events`.execute(tx);
        const jobs = await sql<{ queued: string; running: string; failed: string }>`
          SELECT count(*) FILTER (WHERE state = 'queued')::text AS queued,
                 count(*) FILTER (WHERE state IN ('running', 'gating', 'repairing', 'waiting_answer'))::text AS running,
                 count(*) FILTER (WHERE state = 'failed' AND state_since > ${now}::timestamptz - interval '1 day')::text AS failed
            FROM build_jobs`.execute(tx);
        const requests = await sql<{ n: string }>`SELECT count(*)::text AS n FROM service_requests WHERE status = 'pending'`.execute(tx);
        const alert = await sql<{ value_permille: number | null; sample: number; firing: boolean }>`SELECT value_permille, sample, firing FROM platform_alerts WHERE key = 'build_success'`.execute(tx);
        const a = alert.rows[0];
        const o = outbox.rows[0];
        const j = jobs.rows[0];
        return {
          database: 'ok' as const,
          outbox: { pending: Number(o?.pending ?? 0), dead: Number(o?.dead ?? 0), oldestPendingSeconds: Math.max(0, Math.round(o?.oldest ?? 0)) },
          jobs: { queued: Number(j?.queued ?? 0), running: Number(j?.running ?? 0), failedLastDay: Number(j?.failed ?? 0) },
          requests: { pending: Number(requests.rows[0]?.n ?? 0) },
          buildSuccess: { ratePermille: a?.value_permille ?? undefined, sample: a?.sample ?? 0, firing: a?.firing ?? false },
          checkedAt: now,
        };
      }),
  };
}
