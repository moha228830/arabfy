// Abandoned carts on Postgres (spec 18.6). A cart that has a contact and lines and that nobody touched since a given
// moment is marked in small batches, each cart locked with SKIP LOCKED so a second run (or a shopper changing the cart
// that moment) is never waited for. The merchant's list reads the lines at today's prices: the cart keeps none.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { AbandonedCart, AbandonedData, AbandonedLine } from '../application/ports.ts';

interface CartRow {
  readonly id: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly abandoned_at: Date;
  readonly updated_at: Date;
  readonly recovery_token: string;
  readonly recovered_at: Date | null;
  readonly recovered_order_id: string | null;
}

interface LineRow {
  readonly cart_id: string;
  readonly variant_id: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly variant_title_ar: string;
  readonly variant_title_en: string;
  readonly quantity: number;
  readonly price_amount: string;
  readonly line_key: string;
  readonly addon_option_ids: readonly string[];
  readonly note: string;
}

const CART_COLUMNS = sql.raw('id, phone, email, abandoned_at, updated_at, recovery_token, recovered_at, recovered_order_id');

async function withLines(tx: Tx, storeId: string, rows: readonly CartRow[]): Promise<readonly AbandonedCart[]> {
  if (rows.length === 0) return [];
  const lines = await sql<LineRow>`
    SELECT l.cart_id, l.variant_id, p.title_ar, p.title_en, v.title_ar AS variant_title_ar, v.title_en AS variant_title_en, l.quantity, l.line_key, l.addon_option_ids, l.note,
           (v.price_amount + coalesce((SELECT sum(o.price_delta_amount) FROM catalog_addon_options o
                                        WHERE o.store_id = l.store_id AND o.id = ANY(l.addon_option_ids)), 0))::text AS price_amount
      FROM cart_lines l
      JOIN catalog_variants v ON v.store_id = l.store_id AND v.id = l.variant_id
      JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id
     WHERE l.store_id = ${storeId} AND l.cart_id = ANY(${rows.map((r) => r.id)}::uuid[])
     ORDER BY l.cart_id, l.line_no`.execute(tx);
  const by = new Map<string, AbandonedLine[]>();
  for (const row of lines.rows) {
    const line: AbandonedLine = {
      variantId: row.variant_id,
      titleAr: row.title_ar,
      titleEn: row.title_en,
      variantTitleAr: row.variant_title_ar,
      variantTitleEn: row.variant_title_en,
      quantity: row.quantity,
      unitPriceMinor: BigInt(row.price_amount),
      lineKey: row.line_key,
      addonOptionIds: row.addon_option_ids,
      note: row.note,
    };
    by.set(row.cart_id, [...(by.get(row.cart_id) ?? []), line]);
  }
  return rows.map((row) => ({
    id: row.id,
    phone: row.phone,
    email: row.email,
    abandonedAt: row.abandoned_at,
    updatedAt: row.updated_at,
    recoveryToken: row.recovery_token,
    recoveredAt: row.recovered_at,
    recoveredOrderId: row.recovered_order_id,
    lines: by.get(row.id) ?? [],
  }));
}

export function abandonedMethods(tx: Tx, storeId: string): AbandonedData {
  return {
    async saveContact(cartId, contact, at) {
      await sql`
        UPDATE carts SET phone = coalesce(${contact.phone ?? null}::text, phone), email = coalesce(${contact.email ?? null}::text, email),
               has_contact = (coalesce(${contact.phone ?? null}::text, phone) IS NOT NULL OR coalesce(${contact.email ?? null}::text, email) IS NOT NULL),
               contact_at = ${at}::timestamptz, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND id = ${cartId}::uuid`.execute(tx);
    },

    async markAbandoned(before, limit, newToken, at) {
      const picked = await sql<{ id: string }>`
        SELECT c.id FROM carts c
         WHERE c.store_id = ${storeId} AND c.has_contact AND c.abandoned_at IS NULL AND c.updated_at < ${before}::timestamptz
           AND EXISTS (SELECT 1 FROM cart_lines l WHERE l.store_id = c.store_id AND l.cart_id = c.id)
         ORDER BY c.updated_at, c.id LIMIT ${limit}
           FOR UPDATE OF c SKIP LOCKED`.execute(tx);
      for (const row of picked.rows) {
        await sql`
          UPDATE carts SET abandoned_at = ${at}::timestamptz, recovery_token = coalesce(recovery_token, ${newToken()})
           WHERE store_id = ${storeId} AND id = ${row.id}::uuid`.execute(tx);
      }
      return picked.rows.length;
    },

    async listAbandoned(after, limit) {
      const r = await sql<CartRow>`
        SELECT ${CART_COLUMNS} FROM carts
         WHERE store_id = ${storeId} AND abandoned_at IS NOT NULL
           AND (${after ?? null}::uuid IS NULL OR (abandoned_at, id) < (SELECT abandoned_at, id FROM carts WHERE store_id = ${storeId} AND id = ${after ?? null}::uuid))
         ORDER BY abandoned_at DESC, id DESC LIMIT ${limit}`.execute(tx);
      return withLines(tx, storeId, r.rows);
    },

    async abandonedSummary() {
      const r = await sql<{ abandoned: number; recovered: number; recovered_orders: number }>`
        SELECT count(*) FILTER (WHERE abandoned_at IS NOT NULL)::integer AS abandoned,
               count(*) FILTER (WHERE recovered_at IS NOT NULL)::integer AS recovered,
               count(*) FILTER (WHERE recovered_order_id IS NOT NULL)::integer AS recovered_orders
          FROM carts WHERE store_id = ${storeId}`.execute(tx);
      const row = r.rows[0];
      return { abandoned: row?.abandoned ?? 0, recovered: row?.recovered ?? 0, recoveredOrders: row?.recovered_orders ?? 0 };
    },

    async cartByRecovery(token) {
      const r = await sql<CartRow>`SELECT ${CART_COLUMNS} FROM carts WHERE store_id = ${storeId} AND recovery_token = ${token} AND abandoned_at IS NOT NULL`.execute(tx);
      return (await withLines(tx, storeId, r.rows))[0];
    },

    async markRecovered(fromCartId, intoCartId, at) {
      await sql`UPDATE carts SET recovered_at = coalesce(recovered_at, ${at}::timestamptz) WHERE store_id = ${storeId} AND id = ${fromCartId}::uuid`.execute(tx);
      await sql`UPDATE carts SET recovered_from = ${fromCartId}::uuid WHERE store_id = ${storeId} AND id = ${intoCartId}::uuid AND ${intoCartId}::uuid <> ${fromCartId}::uuid`.execute(tx);
    },

    async markRecoveredOrder(intoCartId, orderId) {
      await sql`
        UPDATE carts SET recovered_order_id = ${orderId}::uuid
         WHERE store_id = ${storeId} AND recovered_order_id IS NULL
           AND id = (SELECT recovered_from FROM carts WHERE store_id = ${storeId} AND id = ${intoCartId}::uuid)`.execute(tx);
    },
  };
}
