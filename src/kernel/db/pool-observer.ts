// What the database reports about its connection pools (spec 18.1, OBS-2): how many connections each role holds and how
// long callers waited for one. The kernel database only reports; whoever created it decides where the numbers go.
import type { PostgresPool } from 'kysely';
import type pg from 'pg';

export interface PoolStats {
  readonly total: number;
  readonly idle: number;
  readonly waiting: number;
}

export interface PoolObserver {
  /** A pool was created: `stats` reads its state whenever it is asked. */
  pool(role: string, stats: () => PoolStats): void;
  /** One caller got its connection after waiting this long. */
  acquired(role: string, waitedSeconds: number): void;
}

/** The pool as kysely uses it, with the wait for each connection reported. */
export function observePool(pool: pg.Pool, role: string, observer: PoolObserver): PostgresPool {
  observer.pool(role, () => ({ total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount }));
  return {
    options: pool.options,
    async connect() {
      const asked = performance.now();
      const client = await pool.connect();
      observer.acquired(role, (performance.now() - asked) / 1000);
      return client;
    },
    end: () => pool.end(),
  };
}
