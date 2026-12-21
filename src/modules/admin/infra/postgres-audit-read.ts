// The audit log as the admin reads it: the store lines and the platform lines in one list, newest first, each
// with the store's name (so the screen can say it and link to it) and, for platform staff only, the actor's email.
// A merchant's or a shopper's email is never joined in. The lines the HTTP edge writes for an admin move that a
// store line already tells (approve, suspend, reinstate, enter, leave) are left out when they succeeded; a refused
// one stays, because no store line tells it.
import { sql, type RawBuilder } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { AdminReader, AuditRow } from '../application/ports.ts';

const LIKE_ESCAPE = /[\\%_]/gu;
const like = (text: string): string => text.replaceAll(LIKE_ESCAPE, (c) => `\\${c}`);

const TOLD_BY_STORE_LINE = [
  'POST /v1/admin/stores/:storeId/approve',
  'POST /v1/admin/stores/:storeId/suspend',
  'POST /v1/admin/stores/:storeId/reinstate',
  'POST /v1/admin/stores/:storeId/enter',
  'POST /v1/admin/stores/:storeId/leave',
];

function details(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

interface Row {
  source: 'store' | 'platform';
  id: string;
  store_id: string | null;
  store_name: string | null;
  actor_kind: string | null;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  outcome: string | null;
  details: unknown;
  created_at: Date;
}

export function createPostgresAuditRead(db: Pick<Database, 'withPlatform'>): Pick<AdminReader, 'audit'> {
  return {
    audit: (query) =>
      db.withPlatform(async (tx) => {
        const filters: RawBuilder<unknown>[] = [sql`NOT (m.source = 'platform' AND m.outcome = 'ok' AND m.action = ANY (${TOLD_BY_STORE_LINE}::text[]))`];
        if (query.storeId !== undefined) filters.push(sql`m.store_id = ${query.storeId}`);
        if (query.store !== undefined) filters.push(sql`(s.name ILIKE ${`%${like(query.store)}%`} OR s.subdomain ILIKE ${`%${like(query.store)}%`})`);
        if (query.action !== undefined) filters.push(sql`m.action ILIKE ${`${like(query.action)}%`}`);
        if (query.actorKind !== undefined) filters.push(sql`m.actor_kind = ${query.actorKind}`);
        const merged = sql`
          WITH merged AS (
            SELECT 'store' AS source, id, store_id, actor_kind, actor_id, action, outcome, details, created_at FROM audit_log
            UNION ALL
            SELECT 'platform', id, NULL::uuid, actor_kind, actor_id, action, outcome, jsonb_build_object('status', status), created_at FROM account_audit_log
          )`;
        const from = sql`FROM merged m LEFT JOIN stores s ON s.id = m.store_id WHERE ${sql.join(filters, sql` AND `)}`;
        const total = await sql<{ n: string }>`${merged} SELECT count(*) AS n ${from}`.execute(tx);
        const rows = await sql<Row>`
          ${merged}
          SELECT m.source, m.id, m.store_id, s.name AS store_name, m.actor_kind, m.actor_id,
                 (SELECT a.email FROM accounts a WHERE m.actor_kind = 'platform_admin' AND a.id = m.actor_id) AS actor_email,
                 m.action, m.outcome, m.details, m.created_at
            ${from} ORDER BY m.created_at DESC, m.id DESC LIMIT ${query.limit} OFFSET ${query.offset}`.execute(tx);
        const items: AuditRow[] = rows.rows.map((r) => ({
          source: r.source,
          id: r.id,
          storeId: r.store_id ?? undefined,
          storeName: r.store_name ?? undefined,
          actorKind: r.actor_kind ?? undefined,
          actorId: r.actor_id ?? undefined,
          actorEmail: r.actor_email ?? undefined,
          action: r.action,
          outcome: r.outcome ?? undefined,
          details: details(r.details),
          createdAt: r.created_at,
        }));
        return { items, total: Number(total.rows[0]?.n ?? 0) };
      }),
  };
}
