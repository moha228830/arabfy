// FunnelRecorder on Postgres. The funnel table is a platform table the app role
// may only INSERT into, so a write opens a transaction under the reserved
// platform scope (like identity), or joins the one an outbox consumer is running.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { FunnelEvent } from '../domain/funnel.ts';
import type { FunnelRecorder } from '../application/ports.ts';

const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';

/** The statement itself, for a caller that already holds a transaction (an outbox consumer). */
export async function insertFunnelEvent(tx: Tx, event: FunnelEvent): Promise<void> {
  await sql`
    INSERT INTO funnel_events (id, kind, account_id, store_ref, subject_id, value, at)
    VALUES (${event.id}, ${event.kind}, ${event.accountId ?? null}::uuid, ${event.storeRef ?? null}::uuid,
            ${event.subjectId ?? null}::uuid, ${event.value ?? 0}, ${event.at})
    ON CONFLICT (id) DO NOTHING`.execute(tx);
}

export function createPostgresFunnelRecorder(db: Pick<Database, 'withStore'>): FunnelRecorder {
  return {
    record: (event) => db.withStore(PLATFORM_SCOPE, (tx) => insertFunnelEvent(tx, event)),
  };
}
