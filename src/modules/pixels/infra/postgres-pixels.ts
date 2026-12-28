// The pixels on Postgres (migration 0220). Apps, orders and customers are read from their tables, in the transaction of one store.
import type { OrderStatus } from '../../orders/index.ts';
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { PixelsRepository, PixelsTx } from '../application/ports.ts';

const STORE = sql`NULLIF(current_setting('app.store_id', true), '')::uuid`;

interface OrderRow {
  readonly id: string;
  readonly status: OrderStatus;
  readonly total_minor: string;
  readonly currency: string;
  readonly created_at: Date;
}

const orderOf = (r: OrderRow) => ({ orderId: r.id, status: r.status, totalMinor: r.total_minor, currency: r.currency, createdAt: r.created_at });

function storeTx(tx: Tx): PixelsTx {
  return {
    async enabled() {
      const r = await sql<{ app_id: string; settings: Record<string, string>; secret_hints: Record<string, string> }>`SELECT app_id, settings, secret_hints FROM app_installs WHERE store_id = ${STORE} AND kind = 'tracking' AND state = 'enabled'`.execute(tx);
      return r.rows.map((row) => ({ appId: row.app_id, settings: row.settings, hasToken: row.secret_hints['access_token'] !== undefined }));
    },
    async currency() {
      return (await sql<{ currency: string }>`SELECT currency FROM pub_stores_profile`.execute(tx)).rows[0]?.currency;
    },
    async banner() {
      return (await sql<{ cookie_banner: boolean }>`SELECT cookie_banner FROM pixel_settings`.execute(tx)).rows[0]?.cookie_banner ?? false;
    },
    async saveBanner(on, at) {
      await sql`
        INSERT INTO pixel_settings (store_id, cookie_banner, updated_at) VALUES (${STORE}, ${on}, ${at}::timestamptz)
        ON CONFLICT (store_id) DO UPDATE SET cookie_banner = EXCLUDED.cookie_banner, updated_at = EXCLUDED.updated_at`.execute(tx);
    },
    async orderByToken(token) {
      const r = await sql<OrderRow>`SELECT id, status, total_minor::text AS total_minor, currency, created_at FROM orders WHERE store_id = ${STORE} AND tracking_token = ${token}`.execute(tx);
      return r.rows[0] === undefined ? undefined : orderOf(r.rows[0]);
    },
    async orderForClaim(orderId) {
      const r = await sql<OrderRow & { tracking_token: string }>`SELECT id, status, total_minor::text AS total_minor, currency, created_at, tracking_token FROM orders WHERE store_id = ${STORE} AND id = ${orderId}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { ...orderOf(row), token: row.tracking_token };
    },
    async claimPurchase(orderId, at) {
      const r = await sql`INSERT INTO pixel_purchase_claims (store_id, order_id, claimed_at) VALUES (${STORE}, ${orderId}::uuid, ${at}::timestamptz) ON CONFLICT DO NOTHING`.execute(tx);
      return Number(r.numAffectedRows ?? 0) > 0;
    },
    async queueServerEvent(orderId, at) {
      await sql`INSERT INTO pixel_server_events (store_id, order_id, next_attempt_at, created_at) VALUES (${STORE}, ${orderId}::uuid, ${at}::timestamptz, ${at}::timestamptz) ON CONFLICT DO NOTHING`.execute(tx);
    },
    async takeDue(now, limit, holdUntil) {
      const r = await sql<{ order_id: string; attempts: number }>`
        UPDATE pixel_server_events SET next_attempt_at = ${holdUntil}::timestamptz
         WHERE (store_id, order_id) IN (SELECT store_id, order_id FROM pixel_server_events WHERE status = 'pending' AND next_attempt_at <= ${now}::timestamptz ORDER BY next_attempt_at, order_id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        RETURNING order_id, attempts`.execute(tx);
      return r.rows.map((row) => ({ orderId: row.order_id, attempts: row.attempts }));
    },
    async orderForEvent(orderId) {
      const r = await sql<OrderRow & { phone: string; contact_email: string; consent: string | null }>`
        SELECT o.id, o.status, o.total_minor::text AS total_minor, o.currency, o.created_at, o.phone, o.contact_email, c.marketing_consent AS consent
          FROM orders o LEFT JOIN customers c ON c.store_id = o.store_id AND c.id = o.customer_id
         WHERE o.store_id = ${STORE} AND o.id = ${orderId}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { ...orderOf(row), phone: row.phone, email: row.contact_email, consent: row.consent === 'yes' };
    },
    async markSent(orderId, at) {
      await sql`UPDATE pixel_server_events SET status = 'sent', sent_at = ${at}::timestamptz, last_error = '' WHERE order_id = ${orderId}::uuid`.execute(tx);
    },
    async markSkipped(orderId) {
      await sql`UPDATE pixel_server_events SET status = 'skipped' WHERE order_id = ${orderId}::uuid`.execute(tx);
    },
    async markFailed(orderId, f) {
      await sql`UPDATE pixel_server_events SET attempts = ${f.attempts}, next_attempt_at = ${f.next}::timestamptz, last_error = ${f.code}, status = ${f.dead ? 'dead' : 'pending'} WHERE order_id = ${orderId}::uuid`.execute(tx);
    },
  };
}

export function createPostgresPixels(db: Database): PixelsRepository {
  return {
    inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn(storeTx(tx))),
    async storesDue(now) {
      const rows = await db.withPlatform(async (tx) => (await sql<{ store_id: string }>`SELECT DISTINCT store_id FROM pixel_server_events WHERE status = 'pending' AND next_attempt_at <= ${now}::timestamptz`.execute(tx)).rows);
      return rows.map((r) => r.store_id);
    },
  };
}
