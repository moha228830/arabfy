// The points side of a checkout, on the order's transaction (spec 18.14): the programme's limits make a discount out of the
// points, and the balance is taken by a conditional update, so two orders never spend more than it holds.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { redemption, type Redemption } from '../domain/points.ts';
import { appendLoyalty } from './postgres-loyalty.ts';

export function loyaltyTenders(tx: Tx, storeId: string) {
  return {
    /** The discount the points would make now; nothing when the programme is off or the points do not reach its limits. */
    async quoteRedemption(customerId: string, asked: bigint, goodsMinor: bigint): Promise<Redemption> {
      const s = (
        await sql<{ enabled: boolean; point_value_minor: string; min_redeem_points: string; max_share_percent: number }>`
          SELECT enabled, point_value_minor::text AS point_value_minor, min_redeem_points::text AS min_redeem_points, max_share_percent FROM loyalty_settings WHERE store_id = ${storeId}`.execute(tx)
      ).rows[0];
      if (s === undefined || !s.enabled) return { points: 0n, amountMinor: 0n };
      const account = (await sql<{ available: string }>`SELECT available::text AS available FROM loyalty_accounts WHERE store_id = ${storeId} AND customer_id = ${customerId}::uuid`.execute(tx)).rows[0];
      return redemption({ asked, balance: BigInt(account?.available ?? '0'), goodsMinor, terms: { pointValueMinor: BigInt(s.point_value_minor), minRedeemPoints: BigInt(s.min_redeem_points), maxSharePercent: s.max_share_percent } });
    },
    /** Takes the points for the order; false when the balance no longer holds them. */
    async redeem(orderId: string, customerId: string, r: Redemption, at: Date): Promise<boolean> {
      const taken = await sql`
        UPDATE loyalty_accounts SET available = available - ${r.points.toString()}::bigint
         WHERE store_id = ${storeId} AND customer_id = ${customerId}::uuid AND available >= ${r.points.toString()}::bigint RETURNING customer_id`.execute(tx);
      if (taken.rows.length === 0) return false;
      // The account moved already, by the condition above: the row records it.
      await sql`
        INSERT INTO loyalty_ledger (store_id, customer_id, kind, bucket, points, order_id, actor_kind, actor_id, at)
        VALUES (${storeId}, ${customerId}::uuid, 'redeem', 'available', ${(-r.points).toString()}::bigint, ${orderId}::uuid, 'shopper', 'checkout', ${at}::timestamptz)`.execute(tx);
      await sql`INSERT INTO loyalty_redemptions (store_id, order_id, customer_id, points, amount_minor, at) VALUES (${storeId}, ${orderId}::uuid, ${customerId}::uuid, ${r.points.toString()}::bigint, ${r.amountMinor.toString()}::bigint, ${at}::timestamptz)`.execute(tx);
      return true;
    },
    /** An order that ended gives its redeemed points back, once. */
    async releaseRedemption(orderId: string, at: Date): Promise<void> {
      const r = (await sql<{ customer_id: string; points: string }>`UPDATE loyalty_redemptions SET returned = true WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid AND NOT returned RETURNING customer_id, points::text AS points`.execute(tx)).rows[0];
      if (r === undefined) return;
      await appendLoyalty(tx, storeId, { customerId: r.customer_id, kind: 'redeem_return', bucket: 'available', points: BigInt(r.points), orderId, reason: '', expiresAt: null, onceKey: null }, { kind: 'system', id: 'order' }, at);
    },
  };
}
export type LoyaltyTenders = ReturnType<typeof loyaltyTenders>;
