// The gift card side of a checkout, on the transaction the order (or the page) opened (spec 18.14): look up a typed code,
// and take its money by a conditional update, so two orders never spend more than a card holds.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { codeHash, normalizeCode } from '../domain/code.ts';

export interface SpendableCard {
  readonly id: string;
  readonly last4: string;
  readonly balanceMinor: bigint;
}

export function giftCardTenders(tx: Tx, storeId: string) {
  return {
    /** The gift card products among these. */
    async giftProducts(productIds: readonly string[]): Promise<ReadonlySet<string>> {
      if (productIds.length === 0) return new Set();
      const r = await sql<{ product_id: string }>`SELECT product_id FROM gift_card_products WHERE store_id = ${storeId} AND product_id = ANY(${[...productIds]}::uuid[])`.execute(tx);
      return new Set(r.rows.map((p) => p.product_id));
    },
    /** The card this code names, if it can be spent now; a wrong, spent, expired or disabled code are all `undefined`. */
    async findCard(typed: string, at: Date): Promise<SpendableCard | undefined> {
      const code = normalizeCode(typed);
      if (code === undefined) return undefined;
      const row = (
        await sql<{ id: string; last4: string; balance_minor: string }>`
          SELECT id, last4, balance_minor::text AS balance_minor FROM gift_cards
           WHERE store_id = ${storeId} AND code_hash = ${codeHash(storeId, code)} AND status = 'active' AND balance_minor > 0 AND (expires_at IS NULL OR expires_at > ${at}::timestamptz)`.execute(tx)
      ).rows[0];
      return row === undefined ? undefined : { id: row.id, last4: row.last4, balanceMinor: BigInt(row.balance_minor) };
    },
    /** Takes the amount from the card for the order; false when it no longer holds it. */
    async takeCard(orderId: string, cardId: string, amountMinor: bigint, at: Date): Promise<boolean> {
      const taken = await sql`
        UPDATE gift_cards SET balance_minor = balance_minor - ${amountMinor.toString()}::bigint
         WHERE store_id = ${storeId} AND id = ${cardId}::uuid AND status = 'active' AND balance_minor >= ${amountMinor.toString()}::bigint AND (expires_at IS NULL OR expires_at > ${at}::timestamptz)
        RETURNING id`.execute(tx);
      if (taken.rows.length === 0) return false;
      await sql`
        INSERT INTO gift_card_ledger (store_id, gift_card_id, kind, amount_minor, order_id, actor_kind, actor_id, at)
        VALUES (${storeId}, ${cardId}::uuid, 'redeem', ${(-amountMinor).toString()}::bigint, ${orderId}::uuid, 'shopper', 'checkout', ${at}::timestamptz)`.execute(tx);
      await sql`INSERT INTO order_gift_tenders (store_id, order_id, gift_card_id, amount_minor, at) VALUES (${storeId}, ${orderId}::uuid, ${cardId}::uuid, ${amountMinor.toString()}::bigint, ${at}::timestamptz)`.execute(tx);
      return true;
    },
    /** An order that ended before its money was taken: what its cards paid goes back, once. A collected order's goes back with its refund rows. */
    async releaseCards(orderId: string, at: Date): Promise<void> {
      await sql`
        SELECT gift_card_give_back(${storeId}, ${orderId}::uuid, NULL, 'release', 'system', 'order', ${at}::timestamptz)
         WHERE NOT EXISTS (SELECT 1 FROM payment_transactions p WHERE p.store_id = ${storeId} AND p.order_id = ${orderId}::uuid
                            GROUP BY p.order_id HAVING sum(CASE p.kind WHEN 'capture' THEN p.gift_minor WHEN 'correction' THEN -p.gift_minor ELSE 0 END) > 0)`.execute(tx);
    },
  };
}
export type GiftCardTenders = ReturnType<typeof giftCardTenders>;
