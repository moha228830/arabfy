// The time zone a store's dates are shown in (spec 18.10): its currency's, read from the store's own row; UTC when the
// currency is none the platform knows.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { timeZoneOf } from '../../overview/index.ts';

export function createPostgresStoreTimeZone(db: Pick<Database, 'withStore'>): (storeId: string) => Promise<string> {
  return (storeId) =>
    db.withStore(storeId, async (tx) => {
      const row = (await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx)).rows[0];
      return row !== undefined && isCurrencyCode(row.currency) ? timeZoneOf(row.currency) : 'UTC';
    });
}
