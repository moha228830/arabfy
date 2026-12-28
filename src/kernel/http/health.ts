// The two health paths of spec 18, for the load balancer and the monitor: `/healthz` says the program is alive (it
// answers, nothing else is asked), `/readyz` says it can do its work: the database answers, the outbox's oldest
// waiting event is not older than five minutes (the dispatcher that delivers events is running; spec 18 has this as an
// alert too), and the program is not leaving (after SIGTERM it answers 503 at once, spec 18.1). Both are public and carry no data about anyone: a status word and one word per check.
import { sql } from 'kysely';
import type { Clock } from '../clock.ts';
import type { Database } from '../db/index.ts';
import type { RoutePlugin } from './routes.ts';

/** What says the program is leaving (compose/shutdown.ts gives it). */
export interface Drain {
  isDraining(): boolean;
}

/** An event waiting longer than this is a dispatcher that is not running. */
export const OUTBOX_MAX_AGE_SECONDS = 300;
const DATABASE_WAIT_MS = 3000;

export interface Readiness {
  readonly status: 'ready' | 'not_ready';
  readonly checks: { readonly database: 'ok' | 'down'; readonly outbox: 'ok' | 'late' | 'unknown'; readonly draining: 'no' | 'yes' };
}

/** Seconds the oldest event not yet delivered has waited; 0 when none waits. Fails when the database does not answer in time. */
export async function oldestOutboxAgeSeconds(db: Pick<Database, 'withPlatform'>, clock: Clock): Promise<number> {
  const now = clock.now();
  return Promise.race([
    db.withPlatform(async (tx) => {
      const r = await sql<{ age: number | null }>`
        SELECT extract(epoch FROM (${now}::timestamptz - min(created_at)))::float8 AS age
          FROM outbox_events WHERE done_at IS NULL AND dead_at IS NULL`.execute(tx);
      return r.rows[0]?.age ?? 0;
    }),
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('database wait')), DATABASE_WAIT_MS).unref()),
  ]);
}

export async function readiness(db: Pick<Database, 'withPlatform'>, clock: Clock, drain: Pick<Drain, 'isDraining'>): Promise<Readiness> {
  const draining = drain.isDraining() ? 'yes' : 'no';
  try {
    const age = await oldestOutboxAgeSeconds(db, clock);
    const late = age > OUTBOX_MAX_AGE_SECONDS;
    return { status: late || draining === 'yes' ? 'not_ready' : 'ready', checks: { database: 'ok', outbox: late ? 'late' : 'ok', draining } };
  } catch {
    return { status: 'not_ready', checks: { database: 'down', outbox: 'unknown', draining } };
  }
}

export function healthRoutes(input: { readonly db: Pick<Database, 'withPlatform'>; readonly clock: Clock; readonly drain: Pick<Drain, 'isDraining'> }): RoutePlugin {
  return (routes) => {
    routes.get('/healthz', { kind: 'public' }, ({ reply }) => reply.header('cache-control', 'no-store').send({ status: 'ok' }));
    routes.get('/readyz', { kind: 'public' }, async ({ reply }) => {
      const state = await readiness(input.db, input.clock, input.drain);
      return reply.header('cache-control', 'no-store').code(state.status === 'ready' ? 200 : 503).send(state);
    });
  };
}
