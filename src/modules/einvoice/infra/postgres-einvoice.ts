// EinvoiceRepository on Postgres through the kernel's withStore (the app role, row level security on, one transaction).
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { EinvoiceRepository } from '../application/ports.ts';
import { einvoiceMethods } from './einvoice-sql.ts';

export function createPostgresEinvoice(db: Database): EinvoiceRepository {
  return {
    inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn(einvoiceMethods(tx, storeId))),

    // The worker sees, across stores, which stores have something to do and nothing more (migration 0150).
    async storesWithWork(kind, now, limit) {
      const rows = await db.withPlatform(async (tx) =>
        kind === 'sign'
          ? (await sql<{ store_id: string }>`SELECT DISTINCT store_id FROM einvoice_pending LIMIT ${limit}`.execute(tx)).rows
          : (await sql<{ store_id: string }>`
              SELECT DISTINCT store_id FROM einvoice_submissions
               WHERE state = 'pending' AND next_attempt_at <= ${now}::timestamptz AND (claimed_until IS NULL OR claimed_until <= ${now}::timestamptz) LIMIT ${limit}`.execute(tx)).rows,
      );
      return rows.map((r) => r.store_id);
    },
  };
}
