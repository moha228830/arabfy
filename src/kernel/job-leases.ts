// The lease every periodic job takes before it runs (spec 18.1, SCL-8; table job_leases, migration 0043).
//
// A worker runs a job only when it takes the job's row: absent, or expired by the database's own clock, in one
// INSERT ... ON CONFLICT DO UPDATE ... WHERE expires_at < now(). While the job runs a heartbeat keeps the row; when it
// ends the row is kept until the end of the job's interval, so across any number of workers the job runs once per
// interval, and a holder that dies mid-run loses the row after one lease, not after the interval. Rows are plain table
// rows: no session-level advisory lock, which would not survive a transaction-mode pooler.
import { sql } from 'kysely';
import type { Database } from './db/index.ts';

const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';
/** A job that runs longer than this without its holder renewing is taken as dead, whatever its interval. */
const MAX_LEASE_MS = 30_000;

export interface JobLeases {
  /** Runs `task` if the job is free. Resolves true when it ran (a task that throws rejects), false when another worker has it. */
  runLeased(name: string, intervalMs: number, task: () => Promise<unknown>): Promise<boolean>;
}

export interface JobLeaseOptions {
  readonly db: Pick<Database, 'withStore'>;
  /** Tells this process from the others; an opaque id. */
  readonly holder: string;
  /** How long a running job's lease lasts without a heartbeat. Default 30 s, and never longer than the job's interval. */
  readonly maxLeaseMs?: number;
  /** How often a running job renews its lease. Default a third of the lease. */
  readonly heartbeatMs?: number;
  /** Told when a heartbeat fails: the next one tries again, and the lease may run out meanwhile. */
  readonly onError?: (error: unknown) => void;
}

/** A length of time as SQL, to add to now(). */
const forMs = (ms: number) => sql`${Math.max(0, Math.round(ms))}::double precision * interval '1 millisecond'`;

export function createJobLeases(options: JobLeaseOptions): JobLeases {
  const { db, holder } = options;

  async function acquire(name: string, leaseMs: number): Promise<boolean> {
    const taken = await db.withStore(PLATFORM_SCOPE, (tx) =>
      sql`INSERT INTO job_leases (name, holder, expires_at) VALUES (${name}, ${holder}, now() + ${forMs(leaseMs)})
          ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
          WHERE job_leases.expires_at < now()
          RETURNING holder`.execute(tx),
    );
    return taken.rows.length > 0;
  }

  /** Moves the holder's own row to `now() + ms`; nothing changes when the row is another worker's. */
  async function extend(name: string, ms: number): Promise<void> {
    await db.withStore(PLATFORM_SCOPE, (tx) =>
      sql`UPDATE job_leases SET expires_at = now() + ${forMs(ms)} WHERE name = ${name} AND holder = ${holder}`.execute(tx),
    );
  }

  function keepAlive(name: string, leaseMs: number): () => Promise<void> {
    let beating: Promise<void> = Promise.resolve();
    const timer = setInterval(() => {
      beating = beating.then(() => extend(name, leaseMs)).catch((error: unknown) => options.onError?.(error));
    }, options.heartbeatMs ?? Math.max(50, Math.floor(leaseMs / 3)));
    timer.unref();
    return () => {
      clearInterval(timer);
      return beating;
    };
  }

  return {
    async runLeased(name, intervalMs, task) {
      const leaseMs = Math.min(intervalMs, options.maxLeaseMs ?? MAX_LEASE_MS);
      if (!(await acquire(name, leaseMs))) return false;
      const startedAt = performance.now();
      const stopBeating = keepAlive(name, leaseMs);
      try {
        await task();
      } finally {
        await stopBeating();
        // The interval counts from the start of the run, so a slow run does not push the next one further out.
        await extend(name, intervalMs - (performance.now() - startedAt)).catch((error: unknown) => options.onError?.(error));
      }
      return true;
    },
  };
}
