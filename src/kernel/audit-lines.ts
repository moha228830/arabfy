// The two audit tables are the kernel's: a module never writes them itself, it hands the line here, on its own
// transaction, so the line commits or rolls back with the change it records. A column left out takes its default.
import { sql, type RawBuilder } from 'kysely';
import type pg from 'pg';
import type { Tx } from './db/index.ts';

export interface AuditLine {
  readonly storeId: string;
  /** Made by the database when left out. */
  readonly id?: string | undefined;
  readonly actorId: string | null;
  readonly actorKind?: string | undefined;
  readonly action: string;
  readonly entityType: string;
  readonly entityId?: string | null | undefined;
  /** JSON text. */
  readonly details?: string | undefined;
  readonly requestId?: string | undefined;
  readonly outcome?: string | undefined;
  readonly scope?: string | null | undefined;
  readonly at: Date | string;
}

const or = (value: string | null | undefined): RawBuilder<unknown> => (value === undefined ? sql`DEFAULT` : sql`${value}`);

export async function writeAuditLine(tx: Tx, line: AuditLine): Promise<void> {
  await sql`
    INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, entity_id, details, request_id, outcome, scope, created_at)
    VALUES (${line.storeId}, ${line.id ?? sql`gen_random_uuid()`}, ${line.actorId}, ${or(line.actorKind)}, ${line.action}, ${line.entityType}, ${or(line.entityId)},
            ${or(line.details)}, ${or(line.requestId)}, ${or(line.outcome)}, ${or(line.scope)}, ${line.at})`.execute(tx);
}

/** The platform's own line for something an operator did on the server, on a plain connection (a command line tool). */
export async function writeOperatorAuditLine(client: Pick<pg.Client, 'query'>, line: { readonly id: string; readonly actorId: string; readonly name: string; readonly tool: string; readonly at: Date }): Promise<void> {
  await client.query(`INSERT INTO account_audit_log (id, actor_kind, actor_id, action, outcome, status, request_id, created_at) VALUES ($1, 'platform_admin', $2, $3, 'ok', 200, $4, $5)`, [
    line.id,
    line.actorId,
    line.name,
    line.tool,
    line.at,
  ]);
}
