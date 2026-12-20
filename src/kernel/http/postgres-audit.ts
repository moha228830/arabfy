// The AuditLog port (audit.ts) on Postgres (spec 15.1, PLT-2). A line that names
// a store is written through that store's own transaction, so row level security
// applies to it like to any tenant row: audit_log. A line with no store (a
// password change, a new recovery sheet, an e-mail confirmation) goes to the
// platform table account_audit_log, in a transaction under the reserved
// all-zero scope that the identity module also uses for its platform tables.
// Both tables are append only (0001, 0009). A line holds ids, a route pattern, a
// status and the request id: no body, no query, no secret.
//
// A failed write rejects; the server logs it and the request is not failed by
// its own audit (server.ts, auth-hook.ts).
import { sql } from 'kysely';
import { systemClock, type Clock } from '../clock.ts';
import type { Database } from '../db/index.ts';
import { createUuidV7Generator } from '../ids.ts';
import type { AuditEntry, AuditLog } from './audit.ts';

/** The scope of a transaction that touches only platform tables: it names no store (stores.id is never nil). */
const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface PostgresAuditDeps {
  readonly db: Pick<Database, 'withStore'>;
  readonly clock?: Clock;
}

export function createPostgresAudit(deps: PostgresAuditDeps): AuditLog {
  const clock = deps.clock ?? systemClock;
  const newId = createUuidV7Generator(clock);

  return {
    async append(entry: AuditEntry): Promise<void> {
      const at = clock.now();
      const id = newId();
      if (entry.storeId === undefined) {
        await deps.db.withStore(PLATFORM_SCOPE, (tx) =>
          sql`
            INSERT INTO account_audit_log (id, actor_kind, actor_id, action, outcome, status, request_id, created_at)
            VALUES (${id}, ${entry.actorKind}, ${entry.actorId}, ${entry.action}, ${entry.outcome}, ${entry.status}, ${entry.requestId}, ${at})`.execute(tx),
        );
        return;
      }
      const storeId = entry.storeId;
      // An actor id that is not an id (an app installation named by a string) is kept in the details, never invented into a column of ids.
      const isId = UUID.test(entry.actorId);
      const details = JSON.stringify({ status: entry.status, ...(entry.code === undefined ? {} : { code: entry.code.slice(0, 64) }), ...(isId ? {} : { actorRef: entry.actorId.slice(0, 64) }) });
      await deps.db.withStore(storeId, (tx) =>
        sql`
          INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, request_id, outcome, scope, details, created_at)
          VALUES (${storeId}, ${id}, ${isId ? entry.actorId : null}, ${entry.actorKind}, ${entry.action}, 'route', ${entry.requestId},
                  ${entry.outcome}, ${entry.scope ?? null}, ${details}::jsonb, ${at})`.execute(tx),
      );
    },
  };
}
