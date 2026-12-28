// ReviewsRepository on Postgres through the kernel's withStore (the app role, row level security on); the job's list of
// stores is read as the platform.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { ReviewsRepository, ReviewStore } from '../application/ports.ts';
import { reviewsTx } from './reviews-sql.ts';

interface StoreRow {
  readonly name_ar: string;
  readonly name_en: string;
  readonly subdomain: string;
}

async function profileOf(tx: Tx, storeId: string): Promise<ReviewStore | undefined> {
  const r = await sql<StoreRow>`SELECT p.name_ar, p.name_en, s.subdomain FROM current_store() s JOIN store_profile p ON p.store_id = s.id WHERE s.id = ${storeId}`.execute(tx);
  const row = r.rows[0];
  return row === undefined ? undefined : { id: storeId, subdomain: row.subdomain, nameAr: row.name_ar, nameEn: row.name_en };
}

export function createPostgresReviews(db: Database): ReviewsRepository {
  return {
    inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn(reviewsTx(tx, storeId))),
    async storeOf(subdomain) {
      const store = await db.resolveStore(subdomain);
      return store === undefined || store.status === 'deleted' ? undefined : db.withStore(store.id, (tx) => profileOf(tx, store.id));
    },
    storeById: (storeId) => db.withStore(storeId, (tx) => profileOf(tx, storeId)),
    async storesWithWork(since) {
      const found = await db.withPlatform((tx) =>
        sql<{ store_id: string }>`
          SELECT DISTINCT store_id FROM order_status_history WHERE machine = 'fulfilment' AND to_status = 'delivered' AND at >= ${since}
          UNION SELECT store_id FROM review_photo_purge`.execute(tx),
      );
      return found.rows.map((r) => r.store_id);
    },
  };
}
