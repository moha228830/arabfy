// The shopper's cart on Postgres. A cart is found by the SHA-256 of its token and
// locked while it changes, so two requests of one shopper never interleave their
// reads and writes; a quantity is added in ONE statement.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { CartData } from '../application/ports.ts';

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
      const r = await sql<{ variant_id: string; quantity: number; line_key: string; addon_option_ids: string[]; note: string }>`
        SELECT variant_id, quantity, line_key, addon_option_ids, note FROM cart_lines
         WHERE store_id = ${storeId} AND cart_id = ${cartId}::uuid ORDER BY line_no`.execute(tx);
      return r.rows.map((row) => ({ variantId: row.variant_id, quantity: row.quantity, lineKey: row.line_key, addonOptionIds: row.addon_option_ids, note: row.note }));
    },

    async addToLine({ cartId, variantId, lineKey, addonOptionIds, note, quantity, at }) {
      await sql`
        INSERT INTO cart_lines (store_id, cart_id, variant_id, line_key, addon_option_ids, note, quantity, created_at, updated_at)
        VALUES (${storeId}, ${cartId}::uuid, ${variantId}::uuid, ${lineKey}, ${[...addonOptionIds]}::uuid[], ${note}, ${quantity}::integer, ${at}::timestamptz, ${at}::timestamptz)
        ON CONFLICT (store_id, cart_id, variant_id, line_key)
        DO UPDATE SET quantity = cart_lines.quantity + EXCLUDED.quantity, updated_at = EXCLUDED.updated_at`.execute(tx);
    },

    async setLine({ cartId, variantId, lineKey, quantity, at }) {
      await sql`
        UPDATE cart_lines SET quantity = ${quantity}::integer, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND cart_id = ${cartId}::uuid AND variant_id = ${variantId}::uuid AND line_key = ${lineKey}`.execute(tx);
    },

    async removeLines(cartId, lines) {
      if (lines.length === 0) return;
      await sql`
        DELETE FROM cart_lines
         WHERE store_id = ${storeId} AND cart_id = ${cartId}::uuid
           AND (variant_id, line_key) IN (SELECT * FROM unnest(${lines.map((l) => l.variantId)}::uuid[], ${lines.map((l) => l.lineKey)}::text[]))`.execute(tx);
    },

    async deleteIdleCarts(before) {
      const r = await sql`DELETE FROM carts WHERE store_id = ${storeId} AND updated_at < ${before}::timestamptz RETURNING id`.execute(tx);
      return r.rows.length;
    },
  };
}
