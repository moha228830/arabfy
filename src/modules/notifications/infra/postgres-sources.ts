// What the notifications module reads of other modules, on Postgres, in the transaction of one store.
// The orders module has no read for a system caller (its use cases take an actor), so the few columns a
// mail needs are read here, from its table, under the same row level security. This is the one place
// this module names another module's table; the day orders exports a read for it, only this file changes.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { Sources } from '../application/ports.ts';
import type { Locale, Merchant, OrderFacts } from '../domain/types.ts';
import type { OrderStatus } from '../../orders/index.ts';

interface OrderRow {
  id: string;
  number: string;
  status: OrderStatus;
  currency: string;
  total_minor: string;
  contact_email: string;
  language: Locale;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = sql`id, number::text AS number, status, currency, total_minor::text AS total_minor, contact_email, language, created_at, updated_at`;

function factsOf(row: OrderRow): OrderFacts {
  return {
    id: row.id,
    number: Number(row.number),
    status: row.status,
    currency: row.currency,
    totalMinor: row.total_minor,
    email: row.contact_email,
    language: row.language,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createPostgresSources(): Sources {
  return {
    async order(tx: Tx, orderId) {
      const r = await sql<OrderRow>`SELECT ${COLUMNS} FROM orders WHERE id = ${orderId}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : factsOf(row);
    },

    async pendingOrders(tx: Tx) {
      const r = await sql<OrderRow>`SELECT ${COLUMNS} FROM orders WHERE status = 'pending_confirmation' ORDER BY created_at, id LIMIT 500`.execute(tx);
      return r.rows.map(factsOf);
    },

    async staleConfirmed(tx: Tx, before) {
      const r = await sql<OrderRow>`
        SELECT ${COLUMNS} FROM orders WHERE status = 'confirmed' AND updated_at <= ${before}::timestamptz ORDER BY updated_at, id LIMIT 500`.execute(tx);
      return r.rows.map(factsOf);
    },

    // The owner's sign-in address and the store's own name and language: the store's `current_store()` and its owner member.
    async merchant(tx: Tx): Promise<Merchant | undefined> {
      const r = await sql<{ email: string; name: string; default_locale: Locale }>`
        SELECT a.email, s.name, s.default_locale
          FROM current_store() s
          JOIN store_members m ON m.store_id = s.id AND m.role = 'owner'
          JOIN accounts a ON a.id = m.account_id`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { email: row.email, locale: row.default_locale, storeName: row.name };
    },
  };
}
