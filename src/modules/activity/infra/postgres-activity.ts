// The activity log's reads (spec 18.13, ACT-5): the store's own audit lines through row level security, newest first, one
// keyset page at a time on audit_log_activity_idx (0192), never an OFFSET.
import { sql, type RawBuilder } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { ActivityQuery, ActivityReader, ActivityRow } from '../application/ports.ts';

interface LineRow {
  readonly id: string;
  readonly at_text: string;
  readonly created_at: Date;
  readonly actor_id: string | null;
  readonly actor_kind: string | null;
  readonly action: string;
  readonly outcome: string | null;
}

function conditions(storeId: string, zone: string, query: ActivityQuery): RawBuilder<unknown>[] {
  const where: RawBuilder<unknown>[] = [sql`store_id = ${storeId}`];
  if (query.after !== undefined) where.push(sql`(created_at, id) < (${query.after.atText}::timestamptz, ${query.after.id}::uuid)`);
  if (query.actorId !== undefined) where.push(sql`actor_id = ${query.actorId}::uuid`);
  if (query.actorKind !== undefined) where.push(sql`actor_kind = ${query.actorKind}`);
  if (query.actions !== undefined) where.push(sql`action = ANY(${[...query.actions]}::text[])`);
  if (query.actionPrefix !== undefined) where.push(sql`starts_with(action, ${query.actionPrefix})`);
  // A line a module writes inside its change has no outcome: the change happened.
  if (query.outcome === 'ok') where.push(sql`(outcome IS NULL OR outcome = 'ok')`);
  else if (query.outcome !== undefined) where.push(sql`outcome = ${query.outcome}`);
  if (query.from !== undefined) where.push(sql`created_at >= (${query.from}::date)::timestamp AT TIME ZONE ${zone}`);
  if (query.to !== undefined) where.push(sql`created_at < ((${query.to}::date + 1)::timestamp AT TIME ZONE ${zone})`);
  return where;
}

export function createPostgresActivityReader(db: Pick<Database, 'withStore'>): ActivityReader {
  return {
    currencyOf: (storeId) =>
      db.withStore(storeId, async (tx) => (await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx)).rows[0]?.currency),
    lines: (storeId, zone, query) =>
      db.withStore(storeId, async (tx) => {
        const { rows } = await sql<LineRow>`
          SELECT id, created_at::text AS at_text, created_at, actor_id, actor_kind, action, outcome FROM audit_log
           WHERE ${sql.join(conditions(storeId, zone, query), sql` AND `)}
           ORDER BY created_at DESC, id DESC LIMIT ${query.limit}`.execute(tx);
        return rows.map((r): ActivityRow => ({ id: r.id, atText: r.at_text, at: r.created_at, actorId: r.actor_id, actorKind: r.actor_kind, action: r.action, outcome: r.outcome }));
      }),
    team: (storeId) =>
      db.withStore(storeId, async (tx) => {
        const { rows } = await sql<{ account_id: string }>`
          SELECT account_id FROM store_members WHERE store_id = ${storeId}
          UNION SELECT owner_account_id FROM current_store() WHERE owner_account_id IS NOT NULL`.execute(tx);
        return rows.map((r) => r.account_id);
      }),
  };
}
