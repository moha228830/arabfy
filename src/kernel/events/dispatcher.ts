// The outbox reader and dispatcher (spec sections 14 and 15).
//
// One run, `runOnce`:
//  1. ENUMERATE as the platform role (read only, all stores): events still to
//     deliver, due by next_attempt_at, and whose writer transaction is OLDER
//     than the oldest running transaction, writer_xid < pg_snapshot_xmin(
//     pg_current_snapshot()). An event whose writer may still commit is never
//     read, so ids committing out of order cannot make the reader skip one.
//  2. For each candidate, open withStore(its store) and CLAIM it with a
//     compare-and-swap: SELECT ... WHERE id AND attempts = <observed> AND still
//     pending AND due AND visible FOR UPDATE SKIP LOCKED. A row another worker
//     holds or already changed returns nothing and is skipped.
//  3. In that same transaction run every registered consumer for the event,
//     each inside a savepoint: skip a consumer that already has a mark for the
//     event (dedupe), else call it and record the mark. A consumer that
//     throws is rolled back to its savepoint and does not undo the others.
//     Delivery mode: 'every' consumers get each event exactly once, never stale;
//     'latest' consumers skip (mark 'stale') an entity version older than one they handled.
//  4. All consumers fine: done_at is set. Otherwise attempts+1 and a backoff
//     (next_attempt_at); the 5th failure sets dead_at, and the event waits for
//     retryDead. A failed or dead event never blocks another: each is its own row.
// The claim, the consumer's writes, the marks and the new state commit together.
import { sql } from 'kysely';
import { systemClock, type Clock } from '../clock.ts';
import type { Database, Tx } from '../db/index.ts';
import { AppError, isAppError } from '../errors.ts';
import { runInTrace } from '../request-scope.ts';
import type { EventPayload } from './envelope.ts';

export interface DeliveredEvent {
  readonly id: string;
  readonly storeId: string;
  readonly type: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly entityVersion: number;
  readonly payload: EventPayload;
  /** 1 on the first delivery attempt. */
  readonly attempt: number;
  /** The id of the request that wrote the event (OBS-3); the consumer runs inside that trace. */
  readonly traceId?: string | undefined;
}

export interface ConsumerContext {
  /** The transaction of the event's store; commits with the delivery mark. */
  readonly tx: Tx;
  readonly event: DeliveredEvent;
}

export interface EventConsumer {
  /** Stable name; the dedupe mark is keyed by it. Lowercase, e.g. 'mailer'. */
  readonly name: string;
  /** Event types to receive; omitted means all. */
  readonly types?: readonly string[];
  /**
   * 'every': each event is processed once, never skipped as stale (a consumer that must act on every event).
   * 'latest': an event is skipped as stale when a higher entity version was already handled (a mirror of state).
   */
  readonly delivery: 'every' | 'latest';
  handle(context: ConsumerContext): Promise<void>;
}

export interface DispatcherOptions {
  readonly db: Database;
  readonly clock?: Clock;
  /** Failures before an event goes dead. Default 5 (NTF-2). */
  readonly maxAttempts?: number;
  /** Milliseconds to wait after the nth failure (n >= 1). Default 30 s doubling, capped at 1 h. */
  readonly backoff?: (failures: number) => number;
  /** Events enumerated per run. Default 50. */
  readonly batchSize?: number;
}

export interface RunOptions {
  /** Only this store's events. */
  readonly storeId?: string;
}

export interface RunSummary {
  /** Events fully delivered: at least one consumer handled them and none failed. */
  readonly delivered: number;
  /** Events every consumer skipped as stale (an older entity version than one handled). */
  readonly ignored: number;
  /** Events that failed and will be tried again. */
  readonly failed: number;
  /** Events that failed for the last time and are now dead. */
  readonly dead: number;
  /** Candidates another worker had taken or that changed meanwhile. */
  readonly skipped: number;
}

export interface DeadEvent {
  readonly id: string;
  readonly type: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly deadAt: Date;
}

export interface Dispatcher {
  register(consumer: EventConsumer): void;
  runOnce(options?: RunOptions): Promise<RunSummary>;
  /** Puts a dead event back in the queue with a fresh attempt count. False if it was not dead. */
  retryDead(storeId: string, eventId: string): Promise<boolean>;
  listDead(storeId: string): Promise<DeadEvent[]>;
}

const CONSUMER_NAME = /^[a-z][a-z0-9_.-]{0,63}$/;
const SAVEPOINT = 'outbox_consumer';

interface Candidate {
  readonly storeId: string;
  readonly id: string;
  readonly attempts: number;
}

interface ClaimedRow {
  id: string;
  store_id: string;
  type: string;
  entity_type: string;
  entity_id: string;
  entity_version: number;
  payload: EventPayload;
  attempts: number;
  trace_id: string | null;
}

type Outcome = 'skipped' | 'delivered' | 'ignored' | 'failed' | 'dead';

function defaultBackoff(failures: number): number {
  return Math.min(30_000 * 2 ** (failures - 1), 3_600_000);
}

// Only a code is kept: an error message may carry personal data.
function errorCode(error: unknown): string {
  if (isAppError(error)) return error.code.slice(0, 100);
  return (error instanceof Error ? error.name : 'consumer_error').slice(0, 100);
}

type DeliveryResult =
  | { readonly kind: 'handled' }
  | { readonly kind: 'stale' }
  | { readonly kind: 'failed'; readonly code: string };

async function hasMark(tx: Tx, consumer: string, eventId: string): Promise<boolean> {
  const r = await sql`SELECT 1 FROM outbox_processed WHERE consumer = ${consumer} AND event_id = ${eventId}`.execute(tx);
  return r.rows.length > 0;
}

async function handledNewer(tx: Tx, consumer: string, row: ClaimedRow): Promise<boolean> {
  const r = await sql`
    SELECT 1 FROM outbox_processed
    WHERE consumer = ${consumer} AND entity_type = ${row.entity_type} AND entity_id = ${row.entity_id}
      AND entity_version > ${row.entity_version} AND outcome = 'handled'
    LIMIT 1`.execute(tx);
  return r.rows.length > 0;
}

async function mark(tx: Tx, consumer: string, row: ClaimedRow, outcome: 'handled' | 'stale', now: Date): Promise<void> {
  await sql`
    INSERT INTO outbox_processed
      (store_id, consumer, event_id, entity_type, entity_id, entity_version, outcome, processed_at)
    VALUES (${row.store_id}, ${consumer}, ${row.id}, ${row.entity_type}, ${row.entity_id},
            ${row.entity_version}, ${outcome}, ${now})
    ON CONFLICT DO NOTHING`.execute(tx);
}

async function claim(tx: Tx, candidate: Candidate, now: Date): Promise<ClaimedRow | undefined> {
  const result = await sql<ClaimedRow>`
    SELECT id, store_id, type, entity_type, entity_id, entity_version, payload, attempts, trace_id
    FROM outbox_events
    WHERE id = ${candidate.id}
      AND attempts = ${candidate.attempts}
      AND done_at IS NULL AND dead_at IS NULL
      AND next_attempt_at <= ${now}
      AND writer_xid < pg_snapshot_xmin(pg_current_snapshot())
    FOR UPDATE SKIP LOCKED`.execute(tx);
  return result.rows[0];
}

// Runs one consumer for the event inside a savepoint, so a failure undoes only its own writes.
async function deliver(tx: Tx, consumer: EventConsumer, row: ClaimedRow, clock: Clock): Promise<DeliveryResult> {
  switch (consumer.delivery) {
    case 'every':
      break;
    case 'latest':
      if (await handledNewer(tx, consumer.name, row)) {
        await mark(tx, consumer.name, row, 'stale', clock.now());
        return { kind: 'stale' };
      }
      break;
  }
  await sql.raw(`SAVEPOINT ${SAVEPOINT}`).execute(tx);
  try {
    const event: DeliveredEvent = {
      id: row.id,
      storeId: row.store_id,
      type: row.type,
      entityType: row.entity_type,
      entityId: row.entity_id,
      entityVersion: row.entity_version,
      payload: row.payload,
      attempt: row.attempts + 1,
      traceId: row.trace_id ?? undefined,
    };
    await runInTrace(event.traceId, () => consumer.handle({ tx, event }));
    await mark(tx, consumer.name, row, 'handled', clock.now());
    await sql.raw(`RELEASE SAVEPOINT ${SAVEPOINT}`).execute(tx);
    return { kind: 'handled' };
  } catch (error) {
    await sql.raw(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`).execute(tx);
    return { kind: 'failed', code: errorCode(error) };
  }
}

export function createDispatcher(options: DispatcherOptions): Dispatcher {
  const { db } = options;
  const clock = options.clock ?? systemClock;
  const maxAttempts = options.maxAttempts ?? 5;
  const backoff = options.backoff ?? defaultBackoff;
  const batchSize = options.batchSize ?? 50;
  const consumers: EventConsumer[] = [];

  async function enumerate(run: RunOptions): Promise<Candidate[]> {
    if (consumers.length === 0) return [];
    const now = clock.now();
    // Narrow by type only when every consumer names its types.
    const types = consumers.every((c) => c.types !== undefined)
      ? [...new Set(consumers.flatMap((c) => c.types ?? []))]
      : undefined;
    return db.withPlatform(async (tx) => {
      const result = await sql<{ store_id: string; id: string; attempts: number }>`
        SELECT store_id, id, attempts
        FROM outbox_events
        WHERE done_at IS NULL AND dead_at IS NULL
          AND next_attempt_at <= ${now}
          AND writer_xid < pg_snapshot_xmin(pg_current_snapshot())
          ${run.storeId === undefined ? sql`` : sql`AND store_id = ${run.storeId}`}
          ${types === undefined ? sql`` : sql`AND type = ANY(${types}::text[])`}
        ORDER BY writer_xid, id
        LIMIT ${batchSize}`.execute(tx);
      return result.rows.map((r) => ({ storeId: r.store_id, id: r.id, attempts: r.attempts }));
    });
  }

  async function process(candidate: Candidate): Promise<Outcome> {
    return db.withStore(candidate.storeId, async (tx) => {
      const row = await claim(tx, candidate, clock.now());
      if (row === undefined) return 'skipped';
      const mine = consumers.filter((c) => c.types === undefined || c.types.includes(row.type));
      const failures: string[] = [];
      let handled = false;
      let stale = false;
      for (const consumer of mine) {
        if (await hasMark(tx, consumer.name, row.id)) {
          handled = true; // delivered earlier: redelivery is a success, not an ignore
          continue;
        }
        const result = await deliver(tx, consumer, row, clock);
        if (result.kind === 'handled') handled = true;
        else if (result.kind === 'stale') stale = true;
        else failures.push(result.code);
      }
      const now = clock.now();
      if (failures.length === 0) {
        await sql`UPDATE outbox_events SET done_at = ${now}, last_error = NULL
                  WHERE store_id = ${row.store_id} AND id = ${row.id}`.execute(tx);
        return stale && !handled ? 'ignored' : 'delivered';
      }
      const attempts = row.attempts + 1;
      const lastError = [...new Set(failures)].join(',').slice(0, 200);
      if (attempts >= maxAttempts) {
        await sql`UPDATE outbox_events SET attempts = ${attempts}, last_error = ${lastError}, dead_at = ${now}
                  WHERE store_id = ${row.store_id} AND id = ${row.id}`.execute(tx);
        return 'dead';
      }
      const next = new Date(now.getTime() + backoff(attempts));
      await sql`UPDATE outbox_events SET attempts = ${attempts}, last_error = ${lastError}, next_attempt_at = ${next}
                WHERE store_id = ${row.store_id} AND id = ${row.id}`.execute(tx);
      return 'failed';
    });
  }

  return {
    register(consumer) {
      if (!CONSUMER_NAME.test(consumer.name) || consumers.some((c) => c.name === consumer.name)) {
        throw new AppError('internal', 'events.consumer_invalid', { details: { name: consumer.name } });
      }
      consumers.push(consumer);
    },

    async runOnce(run = {}) {
      const counts = { delivered: 0, ignored: 0, failed: 0, dead: 0, skipped: 0 };
      for (const candidate of await enumerate(run)) {
        const outcome = await process(candidate);
        counts[outcome] += 1;
      }
      return counts;
    },

    async retryDead(storeId, eventId) {
      return db.withStore(storeId, async (tx) => {
        const r = await sql`
          UPDATE outbox_events SET dead_at = NULL, attempts = 0, next_attempt_at = ${clock.now()}
          WHERE id = ${eventId} AND dead_at IS NOT NULL`.execute(tx);
        return (r.numAffectedRows ?? 0n) > 0n;
      });
    },

    async listDead(storeId) {
      return db.withStore(storeId, async (tx) => {
        const r = await sql<{
          id: string;
          type: string;
          entity_type: string;
          entity_id: string;
          attempts: number;
          last_error: string | null;
          dead_at: Date;
        }>`SELECT id, type, entity_type, entity_id, attempts, last_error, dead_at
           FROM outbox_events WHERE dead_at IS NOT NULL ORDER BY dead_at, id`.execute(tx);
        return r.rows.map((e) => ({
          id: e.id,
          type: e.type,
          entityType: e.entity_type,
          entityId: e.entity_id,
          attempts: e.attempts,
          lastError: e.last_error,
          deadAt: e.dead_at,
        }));
      });
    },
  };
}
