// The WhatsApp queue on Postgres (migration 0221). The order is read from its table, in the transaction of one store.
import type { FulfilmentStatus, OrderStatus } from '../../orders/index.ts';
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import { formatMoney, money } from '../../../kernel/money/money.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import type { MessageKind, MessageStore } from '../application/whatsapp-ports.ts';
import type { Locale } from '../domain/types.ts';

export function createPostgresWhatsapp(db: Pick<Database, 'withPlatform'>): MessageStore<Tx> {
  return {
    async enqueue(tx, m) {
      const r = await sql`
        INSERT INTO whatsapp_messages (store_id, id, idempotency_key, order_id, kind, locale, next_attempt_at, created_at)
        VALUES (NULLIF(current_setting('app.store_id', true), '')::uuid, ${m.id}::uuid, ${m.key}, ${m.orderId}::uuid, ${m.kind}, ${m.locale}, ${m.at}::timestamptz, ${m.at}::timestamptz)
        ON CONFLICT (store_id, idempotency_key) DO NOTHING`.execute(tx);
      return Number(r.numAffectedRows ?? 0) > 0;
    },

    async channelOn(tx) {
      const r = await sql`SELECT 1 FROM app_installs WHERE store_id = NULLIF(current_setting('app.store_id', true), '')::uuid AND kind = 'notifications' AND state = 'enabled' LIMIT 1`.execute(tx);
      return r.rows.length > 0;
    },

    async order(tx, orderId) {
      const r = await sql<{ phone: string; number: string; status: OrderStatus; fulfilment_status: FulfilmentStatus; total_minor: string; currency: string; tracking_token: string; language: Locale; name: string; subdomain: string }>`
        SELECT o.phone, o.number::text AS number, o.status, o.fulfilment_status, o.total_minor::text AS total_minor, o.currency, o.tracking_token, o.language, s.name, s.subdomain
          FROM orders o CROSS JOIN current_store() s WHERE o.store_id = s.id AND o.id = ${orderId}::uuid`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) return undefined;
      return {
        phone: row.phone,
        number: Number(row.number),
        status: row.status,
        fulfilmentStatus: row.fulfilment_status,
        total: isCurrencyCode(row.currency) ? `${formatMoney(money(BigInt(row.total_minor), row.currency))} ${row.currency}` : `${row.total_minor} ${row.currency}`,
        trackingToken: row.tracking_token,
        storeName: row.name,
        subdomain: row.subdomain,
        language: row.language,
      };
    },

    async storesDue(now) {
      const rows = await db.withPlatform(async (tx) => (await sql<{ store_id: string }>`SELECT DISTINCT store_id FROM whatsapp_messages WHERE status = 'pending' AND next_attempt_at <= ${now}::timestamptz`.execute(tx)).rows);
      return rows.map((r) => r.store_id);
    },

    async claimDue(tx, now, limit, holdUntil) {
      const r = await sql<{ id: string; order_id: string; kind: MessageKind; locale: Locale; attempts: number }>`
        UPDATE whatsapp_messages SET next_attempt_at = ${holdUntil}::timestamptz
         WHERE (store_id, id) IN (SELECT store_id, id FROM whatsapp_messages WHERE status = 'pending' AND next_attempt_at <= ${now}::timestamptz ORDER BY next_attempt_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        RETURNING id, order_id, kind, locale, attempts`.execute(tx);
      return r.rows.map((row) => ({ id: row.id, orderId: row.order_id, kind: row.kind, locale: row.locale, attempts: row.attempts }));
    },

    async sentSince(tx, since) {
      const r = await sql<{ n: string }>`SELECT count(*)::text AS n FROM whatsapp_messages WHERE sent_at >= ${since}::timestamptz`.execute(tx);
      return Number(r.rows[0]?.n ?? 0);
    },

    async markSent(tx, id, messageId, at) {
      await sql`UPDATE whatsapp_messages SET status = 'sent', sent_at = ${at}::timestamptz, wamid = ${messageId}, last_error = '' WHERE id = ${id}::uuid`.execute(tx);
    },

    async markSkipped(tx, id) {
      await sql`UPDATE whatsapp_messages SET status = 'skipped' WHERE id = ${id}::uuid`.execute(tx);
    },

    async markFailed(tx, id, f) {
      await sql`UPDATE whatsapp_messages SET attempts = ${f.attempts}, next_attempt_at = ${f.next}::timestamptz, last_error = ${f.code}, status = ${f.dead ? 'dead' : 'pending'} WHERE id = ${id}::uuid`.execute(tx);
    },

    async byMessageId(tx, messageId) {
      const r = await sql<{ order_id: string; kind: MessageKind }>`SELECT order_id, kind FROM whatsapp_messages WHERE wamid = ${messageId}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { orderId: row.order_id, kind: row.kind };
    },

    async setDelivery(tx, messageId, status) {
      // sent < delivered < read; `failed` is written only while nothing said it arrived.
      await sql`
        UPDATE whatsapp_messages SET delivery_status = ${status}
         WHERE wamid = ${messageId}
           AND CASE ${status}::text WHEN 'sent' THEN delivery_status IS NULL
                              WHEN 'delivered' THEN delivery_status IS DISTINCT FROM 'read'
                              WHEN 'read' THEN true
                              ELSE delivery_status IS NULL OR delivery_status = 'sent' END`.execute(tx);
    },
  };
}
