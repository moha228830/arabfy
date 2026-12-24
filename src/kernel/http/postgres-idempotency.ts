// The IdempotencyStore (idempotency.ts) on Postgres (migration 0046). A request of a store is kept under that store's row
// level security; a request with no store under the all-zero scope. Every statement is its own short transaction: the
// request itself runs between the claim and the answer with no transaction held open on its behalf.
import { sql } from 'kysely';
import { systemClock, type Clock } from '../clock.ts';
import type { Database } from '../db/index.ts';
import { CLAIM_STALE_MS, IDEMPOTENCY_TTL_MS, type Claim, type IdempotencyScope, type IdempotencyStore, type KeptAnswer } from './idempotency.ts';

const SWEEP_SCOPES_PER_RUN = 200;

export interface PostgresIdempotencyDeps {
  readonly db: Pick<Database, 'withStore' | 'withPlatform'>;
  readonly clock?: Clock;
}

interface Row {
  fingerprint: string;
  status: number | null;
  content_type: string | null;
  location: string | null;
  body: Buffer | null;
}

export function createPostgresIdempotency(deps: PostgresIdempotencyDeps): IdempotencyStore {
  const { db } = deps;
  const clock = deps.clock ?? systemClock;

  return {
    async claim(scope: IdempotencyScope, fingerprint: string): Promise<Claim> {
      const now = clock.now();
      const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_MS);
      const staleBefore = new Date(now.getTime() - CLAIM_STALE_MS);
      return db.withStore(scope.storeId, async (tx) => {
        // One statement decides who runs: a new key, an expired one, or a claim whose request died, goes to this request.
        const taken = await sql`
          INSERT INTO idempotency_keys (store_id, caller, key, fingerprint, created_at, expires_at)
          VALUES (${scope.storeId}, ${scope.caller}, ${scope.key}, ${fingerprint}, ${now}, ${expiresAt})
          ON CONFLICT (store_id, caller, key) DO UPDATE
            SET fingerprint = EXCLUDED.fingerprint, status = NULL, content_type = NULL, location = NULL, body = NULL,
                created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at
            WHERE idempotency_keys.expires_at <= ${now} OR (idempotency_keys.status IS NULL AND idempotency_keys.created_at <= ${staleBefore})
          RETURNING 1`.execute(tx);
        if (taken.rows.length > 0) return { kind: 'fresh' };
        const found = await sql<Row>`
          SELECT fingerprint, status, content_type, location, body FROM idempotency_keys
           WHERE store_id = ${scope.storeId} AND caller = ${scope.caller} AND key = ${scope.key}`.execute(tx);
        const row = found.rows[0];
        if (row === undefined) return { kind: 'busy' };
        if (row.fingerprint !== fingerprint) return { kind: 'mismatch' };
        if (row.status === null || row.body === null) return { kind: 'busy' };
        return { kind: 'replay', answer: { status: row.status, contentType: row.content_type ?? undefined, location: row.location ?? undefined, body: row.body } };
      });
    },

    async finish(scope: IdempotencyScope, answer: KeptAnswer): Promise<void> {
      await db.withStore(scope.storeId, (tx) =>
        sql`UPDATE idempotency_keys SET status = ${answer.status}, content_type = ${answer.contentType ?? null}, location = ${answer.location ?? null}, body = ${answer.body}
             WHERE store_id = ${scope.storeId} AND caller = ${scope.caller} AND key = ${scope.key} AND status IS NULL`.execute(tx),
      );
    },

    async release(scope: IdempotencyScope): Promise<void> {
      await db.withStore(scope.storeId, (tx) =>
        sql`DELETE FROM idempotency_keys WHERE store_id = ${scope.storeId} AND caller = ${scope.caller} AND key = ${scope.key} AND status IS NULL`.execute(tx),
      );
    },

    async sweep(): Promise<number> {
      const now = clock.now();
      // The platform role sees which scopes have something expired; each is then cleaned inside its own scope.
      const scopes = await db.withPlatform(async (tx) => {
        const found = await sql<{ store_id: string }>`
          SELECT DISTINCT store_id FROM idempotency_keys WHERE expires_at <= ${now} LIMIT ${SWEEP_SCOPES_PER_RUN}`.execute(tx);
        return found.rows.map((row) => row.store_id);
      });
      let deleted = 0;
      for (const storeId of scopes) {
        deleted += await db.withStore(storeId, async (tx) => {
          const gone = await sql`DELETE FROM idempotency_keys WHERE expires_at <= ${now}`.execute(tx);
          return Number(gone.numAffectedRows ?? 0n);
        });
      }
      return deleted;
    },
  };
}
