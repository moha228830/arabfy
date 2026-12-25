// The stock history of a variant (CAT-24): rows of inventory_movements, newest first, with the number of the order a
// movement belongs to. Movements are kept after a variant or an order is gone, so nothing here joins what may be missing.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { Cursor } from '../domain/cursor.ts';
import type { HistoryStore, ImageStore, StockMovement } from '../application/extras-ports.ts';
import { isUuid } from '../domain/stock.ts';

interface MovementRow {
  readonly id: string;
  readonly created_at: Date;
  readonly cursor_at: string;
  readonly reason: string;
  readonly delta: number;
  readonly available_after: number;
  readonly location_id: string;
  readonly order_id: string | null;
  readonly order_number: string | null;
  readonly refund_id: string | null;
  readonly actor_kind: string;
  readonly actor_id: string;
}

export function historyMethods(tx: Tx, storeId: string): HistoryStore & ImageStore {
  return {
    async stockMovements(variantId, limit, after) {
      if (!isUuid(variantId)) return { items: [], next: null };
      const from: Cursor | undefined = after;
      const rows = await sql<MovementRow>`
        SELECT m.id, m.created_at, to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
               m.reason, m.delta, m.available_after, m.location_id, m.order_id, o.number::text AS order_number, m.refund_id, m.actor_kind, m.actor_id
          FROM inventory_movements m
          LEFT JOIN orders o ON o.store_id = m.store_id AND o.id = m.order_id
         WHERE m.store_id = ${storeId} AND m.variant_id = ${variantId}::uuid
           ${from === undefined ? sql`` : sql`AND (m.created_at, m.id) < (${from.at}::timestamptz, ${from.id}::uuid)`}
         ORDER BY m.created_at DESC, m.id DESC LIMIT ${limit + 1}`.execute(tx);
      const page = rows.rows.slice(0, limit);
      const last = page.at(-1);
      const next: Cursor | null = rows.rows.length > limit && last !== undefined ? { at: last.cursor_at, id: last.id } : null;
      const items: StockMovement[] = page.map((m) => ({
        id: m.id,
        at: m.created_at,
        reason: m.reason,
        delta: m.delta,
        availableAfter: m.available_after,
        locationId: m.location_id,
        orderId: m.order_id,
        orderNumber: m.order_number === null ? null : Number(m.order_number),
        refundId: m.refund_id,
        actorKind: m.actor_kind,
        actorId: m.actor_id,
      }));
      return { items, next };
    },

    async productHasImage(productId, imageId) {
      if (!isUuid(productId) || !isUuid(imageId)) return false;
      const r = await sql`SELECT 1 FROM catalog_product_images WHERE store_id = ${storeId} AND product_id = ${productId}::uuid AND id = ${imageId}::uuid`.execute(tx);
      return r.rows.length > 0;
    },
  };
}
