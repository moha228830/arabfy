// The reservation lock on Postgres: a transaction-scoped advisory lock per account,
// then one for the platform, taken in that order on a dedicated connection that
// stays in its transaction while the caller checks the caps and writes the pending
// row. A second request of the same account waits at the lock; the lock goes away
// with the COMMIT or ROLLBACK, so a crashed holder frees it. The platform lock makes
// the daily breaker exact too; it is held for a few queries only.
import type pg from 'pg';
import type { ReservationLock } from '../../application/usage/index.ts';

const LOCK_KEY = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';

export function createPostgresReservationLock(pool: pg.Pool): ReservationLock {
  return {
    async withAccount(accountId, fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(LOCK_KEY, [`arabfy.usage.account:${accountId}`]);
        await client.query(LOCK_KEY, ['arabfy.usage.platform']);
        const result = await fn();
        await client.query('COMMIT');
        return result;
      } catch (caught) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw caught;
      } finally {
        client.release();
      }
    },
  };
}
