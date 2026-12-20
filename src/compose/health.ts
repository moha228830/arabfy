// The two health paths of spec 18, for the load balancer and the monitor: `/healthz` says the program is alive (it
// answers, nothing else is asked), `/readyz` says it can do its work: the database answers, and the outbox's oldest
// waiting event is not older than five minutes (the dispatcher that delivers events is running; spec 18 has this as an
// alert too). Both are public and carry no data about anyone: a status word and one word per check.
import { sql } from 'kysely';
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';

/** An event waiting longer than this is a dispatcher that is not running. */
export const OUTBOX_MAX_AGE_SECONDS = 300;
const DATABASE_WAIT_MS = 3000;

export interface Readiness {
  readonly status: 'ready' | 'not_ready';
  readonly checks: { readonly database: 'ok' | 'down'; readonly outbox: 'ok' | 'late' | 'unknown' };
}

export async function readiness(db: Pick<Database, 'withPlatform'>, clock: Clock): Promise<Readiness> {
  const now = clock.now();
  try {
    const age = await Promise.race([
      db.withPlatform(async (tx) => {
        const r = await sql<{ age: number | null }>`
          SELECT extract(epoch FROM (${now}::timestamptz - min(created_at)))::float8 AS age
            FROM outbox_events WHERE done_at IS NULL AND dead_at IS NULL`.execute(tx);
        return r.rows[0]?.age ?? 0;
      }),
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('database wait')), DATABASE_WAIT_MS).unref()),
    ]);
    const late = age > OUTBOX_MAX_AGE_SECONDS;
    return { status: late ? 'not_ready' : 'ready', checks: { database: 'ok', outbox: late ? 'late' : 'ok' } };
  } catch {
    return { status: 'not_ready', checks: { database: 'down', outbox: 'unknown' } };
  }
}

export function healthRoutes(input: { readonly db: Pick<Database, 'withPlatform'>; readonly clock: Clock }): RoutePlugin {
  return (routes) => {
    routes.get('/healthz', { kind: 'public' }, ({ reply }) => reply.header('cache-control', 'no-store').send({ status: 'ok' }));
    routes.get('/readyz', { kind: 'public' }, async ({ reply }) => {
      const state = await readiness(input.db, input.clock);
      return reply.header('cache-control', 'no-store').code(state.status === 'ready' ? 200 : 503).send(state);
    });
  };
}
