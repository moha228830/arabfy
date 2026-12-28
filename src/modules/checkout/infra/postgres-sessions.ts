// SessionRepository on Postgres: the cart, pricing and merchant methods of the checkout module plus the
// session's own, on one store transaction; and the one question asked with the platform role.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { RecordMarketingConsent } from '../../customers/index.ts';
import type { SessionRepository } from '../application/session-ports.ts';
import type { Tenders } from '../application/tenders.ts';
import { translate } from './errors.ts';
import { checkoutMethods } from './postgres-checkout.ts';
import { sessionMethods } from './session-sql.ts';

export function createPostgresSessions(db: Database, recordConsent: RecordMarketingConsent<Tx>, tenders?: (tx: Tx, storeId: string) => Tenders): SessionRepository {
  return {
    async storeOfSession(tokenHash) {
      const rows = await db.withPlatform(
        async (tx) =>
          (
            await sql<{ store_id: string; subdomain: string; status: string }>`
              SELECT c.store_id, s.subdomain, s.status FROM checkout_sessions c JOIN stores s ON s.id = c.store_id WHERE c.token_hash = ${tokenHash}`.execute(tx)
          ).rows,
      );
      const row = rows[0];
      return row === undefined ? undefined : { storeId: row.store_id, subdomain: row.subdomain, status: row.status };
    },

    async inStore(storeId, fn) {
      try {
        return await db.withStore(storeId, (tx) => fn({ ...checkoutMethods(tx, storeId), ...sessionMethods(tx, storeId, recordConsent), tenders: tenders?.(tx, storeId) }));
      } catch (error) {
        throw translate(error);
      }
    },

    async storesWithExpiredSessions(before) {
      const rows = await db.withPlatform(async (tx) => (await sql<{ store_id: string }>`SELECT DISTINCT store_id FROM checkout_sessions WHERE expires_at < ${before}::timestamptz ORDER BY store_id`.execute(tx)).rows);
      return rows.map((row) => row.store_id);
    },
  };
}
