// The block list, and the lookups of the tracking page with their wrong-guess counters.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { OrdersTransaction } from '../application/ports.ts';
import type { TrackingView } from '../domain/types.ts';
import { fulfilmentStatus, orderStatus, paymentMethod, paymentStatus } from './rows.ts';

type ShopperMethods = Pick<OrdersTransaction, 'blocked' | 'block' | 'unblock' | 'track'>;

interface BlockRow {
  readonly id: string;
  readonly phone: string;
  readonly reason: string;
  readonly created_at: Date;
}

const entryOf = (row: BlockRow) => ({ id: row.id, phone: row.phone, reason: row.reason, createdAt: row.created_at });

export function shopperMethods(tx: Tx, storeId: string, who: { readonly kind: string; readonly id: string }, at: Date): ShopperMethods {

  return {
    async blocked() {
      const r = await sql<BlockRow>`SELECT id, phone, reason, created_at FROM order_blocklist WHERE store_id = ${storeId} ORDER BY created_at, id`.execute(tx);
      return r.rows.map(entryOf);
    },

    async block(input) {
      const r = await sql<BlockRow>`
        INSERT INTO order_blocklist (store_id, id, phone, reason, created_by_kind, created_by_id, created_at)
        VALUES (${storeId}, ${input.id}, ${input.phone}, ${input.reason}, ${who.kind}, ${who.id}, ${at}::timestamptz)
        RETURNING id, phone, reason, created_at`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) throw new Error('the block was not written');
      return entryOf(row);
    },

    async unblock(id) {
      const r = await sql`DELETE FROM order_blocklist WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      return r.numAffectedRows === 1n;
    },

    async track(query, ip, limit) {
      const subjects = ['number' in query ? `number:${query.number}` : '', `ip:${ip}`].filter((s) => s !== '');
      // Old counts are dropped as we go; a source that guessed too often is refused, whatever it asks next.
      await sql`DELETE FROM order_tracking_failures WHERE store_id = ${storeId} AND at < ${at}::timestamptz - ${limit.windowMs * 4} * interval '1 millisecond'`.execute(tx);
      const since = new Date(at.getTime() - limit.windowMs);
      for (const subject of subjects) {
        const r = await sql<{ n: string }>`SELECT count(*) AS n FROM order_tracking_failures WHERE store_id = ${storeId} AND subject = ${subject} AND at > ${since}::timestamptz`.execute(tx);
        if (Number(r.rows[0]?.n ?? 0) >= limit.misses) return { kind: 'limited' };
      }
      const found = await sql<{ id: string; number: string; status: string; fulfilment_status: string; payment_status: string; payment_method: string; currency: string; total_minor: string; zone_id: string | null; created_at: Date }>`
        SELECT id, number::text AS number, status, fulfilment_status, payment_status, payment_method, currency, total_minor::text AS total_minor, zone_id, created_at
          FROM orders WHERE store_id = ${storeId}
           AND ${'token' in query ? sql`tracking_token = ${query.token}` : sql`number = ${query.number} AND phone = ${query.phone}`}`.execute(tx);
      const row = found.rows[0];
      if (row === undefined) {
        for (const subject of subjects) await sql`INSERT INTO order_tracking_failures (store_id, subject, at) VALUES (${storeId}, ${subject}, ${at}::timestamptz)`.execute(tx);
        return { kind: 'miss' };
      }
      const lines = await sql<{ title_ar: string; title_en: string; variant_title_ar: string; variant_title_en: string; quantity: number; unit_price_minor: string }>`
        SELECT title_ar, title_en, variant_title_ar, variant_title_en, quantity, unit_price_minor::text AS unit_price_minor
          FROM order_lines WHERE store_id = ${storeId} AND order_id = ${row.id}::uuid ORDER BY position`.execute(tx);
      const view: TrackingView = {
        number: Number(row.number),
        status: orderStatus(row.status),
        fulfilmentStatus: fulfilmentStatus(row.fulfilment_status),
        paymentStatus: paymentStatus(row.payment_status),
        paymentMethod: paymentMethod(row.payment_method),
        currency: row.currency,
        totalMinor: row.total_minor,
        zoneId: row.zone_id,
        createdAt: row.created_at,
        lines: lines.rows.map((l) => ({ titleAr: l.title_ar, titleEn: l.title_en, variantTitleAr: l.variant_title_ar, variantTitleEn: l.variant_title_en, quantity: l.quantity, unitPriceMinor: l.unit_price_minor })),
      };
      return { kind: 'found', view };
    },
  };
}
