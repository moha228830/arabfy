// The shopper's cart on Postgres. A cart is found by the SHA-256 of its token and
// locked while it changes, so two requests of one shopper never interleave their
// reads and writes; a quantity is added in ONE statement.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { CartData } from '../application/ports.ts';
import { DEFAULT_LINE_QUANTITY_CAP } from '../domain/totals.ts';

export function cartMethods(tx: Tx, storeId: string): CartData {
  return {
    async lockCart(tokenHash) {
      const r = await sql<{ id: string }>`SELECT id FROM carts WHERE store_id = ${storeId} AND token_hash = ${tokenHash} FOR UPDATE`.execute(tx);
      return r.rows[0];
    },

    async createCart({ id, tokenHash, at }) {
      await sql`
        INSERT INTO carts (store_id, id, token_hash, created_at, updated_at)
        VALUES (${storeId}, ${id}::uuid, ${tokenHash}, ${at}::timestamptz, ${at}::timestamptz)`.execute(tx);
    },

    async touchCart(cartId, at) {
      await sql`UPDATE carts SET updated_at = ${at}::timestamptz, abandoned_at = NULL WHERE store_id = ${storeId} AND id = ${cartId}::uuid`.execute(tx);
    },

    async lines(cartId) {
      const r = await sql<{ variant_id: string; quantity: number }>`
        SELECT variant_id, quantity FROM cart_lines
         WHERE store_id = ${storeId} AND cart_id = ${cartId}::uuid ORDER BY line_no`.execute(tx);
      return r.rows.map((row) => ({ variantId: row.variant_id, quantity: row.quantity }));
    },

    async addToLine({ cartId, variantId, quantity, at }) {
      await sql`
        INSERT INTO cart_lines (store_id, cart_id, variant_id, quantity, created_at, updated_at)
        VALUES (${storeId}, ${cartId}::uuid, ${variantId}::uuid, ${quantity}::integer, ${at}::timestamptz, ${at}::timestamptz)
        ON CONFLICT (store_id, cart_id, variant_id)
        DO UPDATE SET quantity = cart_lines.quantity + EXCLUDED.quantity, updated_at = EXCLUDED.updated_at`.execute(tx);
    },

    async setLine({ cartId, variantId, quantity, at }) {
      await sql`
        UPDATE cart_lines SET quantity = ${quantity}::integer, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND cart_id = ${cartId}::uuid AND variant_id = ${variantId}::uuid`.execute(tx);
    },

    async removeLines(cartId, variantIds) {
      if (variantIds.length === 0) return;
      await sql`
        DELETE FROM cart_lines
         WHERE store_id = ${storeId} AND cart_id = ${cartId}::uuid AND variant_id = ANY(${[...variantIds]}::uuid[])`.execute(tx);
    },

    async lineQuantityCap() {
      const r = await sql<{ line_quantity_cap: number }>`SELECT line_quantity_cap FROM order_settings WHERE store_id = ${storeId}`.execute(tx);
      return r.rows[0]?.line_quantity_cap ?? DEFAULT_LINE_QUANTITY_CAP;
    },

    async deleteIdleCarts(before) {
      const r = await sql`DELETE FROM carts WHERE store_id = ${storeId} AND updated_at < ${before}::timestamptz RETURNING id`.execute(tx);
      return r.rows.length;
    },
  };
}
