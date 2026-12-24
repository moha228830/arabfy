// Writing an event. It runs on the caller's transaction (from withStore) and
// never opens one of its own: the event commits or rolls back together with the
// change it announces. The store is the one of the running withStore; a caller
// cannot name another.
import { sql } from 'kysely';
import { systemClock, type Clock } from '../clock.ts';
import { currentStoreId, type Tx } from '../db/index.ts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import { currentTraceId } from '../request-scope.ts';
import { validateEvent, type EventPayload, type NewEvent } from './envelope.ts';
import { defaultEventSchemas } from './schemas.ts';

/** Appends the event and returns its id. */
export async function appendEvent<P extends EventPayload>(
  tx: Tx,
  event: NewEvent<P>,
  clock: Clock = systemClock,
): Promise<string> {
  const storeId = currentStoreId();
  if (storeId === undefined) throw new AppError('internal', 'events.outside_store');
  const payload = validateEvent(event);
  // The event is a public contract: it must match the stored schema of its type (PLT-4).
  defaultEventSchemas().check(event.type, payload);
  const id = newId();
  const now = clock.now();
  // trace_id is the request's id (OBS-3): the dispatcher restores it when a consumer runs. A job with no request has none.
  // writer_xid takes its default, pg_current_xact_id(): the id of THIS transaction.
  await sql`
    INSERT INTO outbox_events
      (store_id, id, type, entity_type, entity_id, entity_version, payload, created_at, next_attempt_at, trace_id)
    VALUES
      (${storeId}, ${id}, ${event.type}, ${event.entityType}, ${event.entityId}, ${event.entityVersion},
       ${JSON.stringify(payload)}::jsonb, ${now}, ${now}, ${currentTraceId() ?? null})
  `.execute(tx);
  return id;
}
