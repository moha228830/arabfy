import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { LoyaltyRepository, LoyaltyTx, NewRow, Who } from '../application/ports.ts';
import type { LoyaltySettings } from '../domain/types.ts';
import { expiredUnspent } from '../domain/points.ts';

const ISO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const AUDIT_KINDS = ['owner', 'staff', 'ai_job', 'platform_admin', 'app', 'account', 'worker', 'api_key'];

/** The one writer of the ledger: the row and the account's sum move together, under the account row's lock. */
export async function appendLoyalty(tx: Tx, storeId: string, row: NewRow, who: Who, at: Date): Promise<boolean> {
  await sql`INSERT INTO loyalty_accounts (store_id, customer_id) VALUES (${storeId}, ${row.customerId}::uuid) ON CONFLICT DO NOTHING`.execute(tx);
  const inserted = await sql`
    INSERT INTO loyalty_ledger (store_id, customer_id, kind, bucket, points, order_id, reason, actor_kind, actor_id, at, expires_at, once_key)
    VALUES (${storeId}, ${row.customerId}::uuid, ${row.kind}, ${row.bucket}, ${row.points.toString()}::bigint, ${row.orderId}::uuid, ${row.reason}, ${who.kind}, ${who.id}, ${at}::timestamptz, ${row.expiresAt}::timestamptz, ${row.onceKey})
    ON CONFLICT (store_id, once_key) DO NOTHING RETURNING id`.execute(tx);
  if (inserted.rows.length === 0) return false;
  const column = row.bucket === 'pending' ? sql`pending` : sql`available`;
  await sql`UPDATE loyalty_accounts SET ${column} = ${column} + ${row.points.toString()}::bigint WHERE store_id = ${storeId} AND customer_id = ${row.customerId}::uuid`.execute(tx);
  return true;
}

function loyaltyMethods(tx: Tx, storeId: string): LoyaltyTx {
  return {
    async settings() {
      const r = (
        await sql<{ enabled: boolean; earn_rate: string; point_value_minor: string; min_redeem_points: string; max_share_percent: number; expiry_months: number | null; welcome_points: string; return_window_days: number }>`
          SELECT enabled, trim_scale(earn_rate)::text AS earn_rate, point_value_minor::text AS point_value_minor, min_redeem_points::text AS min_redeem_points, max_share_percent, expiry_months, welcome_points::text AS welcome_points, return_window_days
            FROM loyalty_settings WHERE store_id = ${storeId}`.execute(tx)
      ).rows[0];
      return r === undefined
        ? undefined
        : { enabled: r.enabled, earnRate: r.earn_rate, pointValueMinor: r.point_value_minor, minRedeemPoints: r.min_redeem_points, maxSharePercent: r.max_share_percent, expiryMonths: r.expiry_months, welcomePoints: r.welcome_points, returnWindowDays: r.return_window_days };
    },
    async saveSettings(s: LoyaltySettings, at) {
      await sql`
        INSERT INTO loyalty_settings (store_id, enabled, earn_rate, point_value_minor, min_redeem_points, max_share_percent, expiry_months, welcome_points, return_window_days, updated_at)
        VALUES (${storeId}, ${s.enabled}, ${s.earnRate}::numeric, ${s.pointValueMinor}::bigint, ${s.minRedeemPoints}::bigint, ${s.maxSharePercent}, ${s.expiryMonths}::integer, ${s.welcomePoints}::bigint, ${s.returnWindowDays}, ${at}::timestamptz)
        ON CONFLICT (store_id) DO UPDATE SET enabled = EXCLUDED.enabled, earn_rate = EXCLUDED.earn_rate, point_value_minor = EXCLUDED.point_value_minor, min_redeem_points = EXCLUDED.min_redeem_points,
          max_share_percent = EXCLUDED.max_share_percent, expiry_months = EXCLUDED.expiry_months, welcome_points = EXCLUDED.welcome_points, return_window_days = EXCLUDED.return_window_days, updated_at = EXCLUDED.updated_at`.execute(tx);
    },
    async openOrder(orderId, s) {
      const order = (await sql<{ customer_id: string | null }>`SELECT customer_id FROM orders WHERE store_id = ${storeId} AND id = ${orderId}::uuid`.execute(tx)).rows[0];
      if (order?.customer_id === undefined || order.customer_id === null) return;
      await sql`INSERT INTO loyalty_accounts (store_id, customer_id) VALUES (${storeId}, ${order.customer_id}::uuid) ON CONFLICT DO NOTHING`.execute(tx);
      await sql`
        INSERT INTO loyalty_orders (store_id, order_id, customer_id, earn_rate, return_window_days, expiry_months, welcome_points)
        VALUES (${storeId}, ${orderId}::uuid, ${order.customer_id}::uuid, ${s.earnRate}::numeric, ${s.returnWindowDays}, ${s.expiryMonths}::integer, ${s.welcomePoints}::bigint)
        ON CONFLICT DO NOTHING`.execute(tx);
    },
    async earning(orderId) {
      // The account first, so two events of one order take turns.
      await sql`SELECT 1 FROM loyalty_accounts a JOIN loyalty_orders o ON o.store_id = a.store_id AND o.customer_id = a.customer_id
                 WHERE a.store_id = ${storeId} AND o.order_id = ${orderId}::uuid FOR UPDATE OF a`.execute(tx);
      const r = (
        await sql<{ customer_id: string; earn_rate: string; return_window_days: number; expiry_months: number | null; welcome_points: string; currency: string; kept: string; status: string; payment_status: string; completed_at: Date | null }>`
          SELECT l.customer_id, l.earn_rate::text AS earn_rate, l.return_window_days, l.expiry_months, l.welcome_points::text AS welcome_points, o.currency,
                 m27a_order_kept(o.store_id, o.id)::text AS kept, o.status, o.payment_status,
                 CASE WHEN o.status = 'completed' THEN (SELECT max(h.at) FROM order_status_history h WHERE h.store_id = o.store_id AND h.order_id = o.id AND h.machine = 'order' AND h.to_status = 'completed') END AS completed_at
            FROM loyalty_orders l JOIN orders o ON o.store_id = l.store_id AND o.id = l.order_id WHERE l.store_id = ${storeId} AND l.order_id = ${orderId}::uuid`.execute(tx)
      ).rows[0];
      if (r === undefined) return undefined;
      return {
        orderId,
        customerId: r.customer_id,
        earnRate: r.earn_rate,
        returnWindowDays: r.return_window_days,
        expiryMonths: r.expiry_months,
        welcomePoints: BigInt(r.welcome_points),
        currency: r.currency,
        keptMinor: BigInt(r.kept),
        ended: ['rejected', 'expired', 'cancelled', 'returned'].includes(r.status),
        completedAt: r.completed_at,
      };
    },
    async orderPoints(orderId) {
      const r = (
        await sql<{ pending: string; available: string }>`
          SELECT coalesce(sum(points) FILTER (WHERE bucket = 'pending'), 0)::text AS pending,
                 coalesce(sum(points) FILTER (WHERE bucket = 'available' AND kind IN ('earn', 'takeback')), 0)::text AS available
            FROM loyalty_ledger WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid`.execute(tx)
      ).rows[0];
      return { pending: BigInt(r?.pending ?? '0'), available: BigInt(r?.available ?? '0') };
    },
    append: (row, who, at) => appendLoyalty(tx, storeId, row, who, at),
    async closeOrder(orderId) {
      await sql`UPDATE loyalty_orders SET open = false WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid`.execute(tx);
    },
    async openOrders(limit) {
      const r = await sql<{ order_id: string }>`
        SELECT l.order_id FROM loyalty_orders l JOIN orders o ON o.store_id = l.store_id AND o.id = l.order_id
         WHERE l.store_id = ${storeId} AND l.open AND o.status IN ('completed', 'rejected', 'expired', 'cancelled', 'returned') LIMIT ${limit}`.execute(tx);
      return r.rows.map((x) => x.order_id);
    },
    async customerExists(customerId) {
      return (await sql`SELECT 1 FROM customers WHERE store_id = ${storeId} AND id = ${customerId}::uuid`.execute(tx)).rows.length > 0;
    },
    async account(customerId) {
      const r = (await sql<{ available: string; pending: string }>`SELECT available::text AS available, pending::text AS pending FROM loyalty_accounts WHERE store_id = ${storeId} AND customer_id = ${customerId}::uuid FOR UPDATE`.execute(tx)).rows[0];
      return { available: BigInt(r?.available ?? '0'), pending: BigInt(r?.pending ?? '0') };
    },
    async entries(customerId) {
      const r = await sql<{ kind: string; bucket: 'pending' | 'available'; points: string; order_id: string | null; number: string | null; reason: string; at: Date; expires_at: Date | null }>`
        SELECT l.kind, l.bucket, l.points::text AS points, l.order_id, o.number::text AS number, l.reason, l.at, l.expires_at
          FROM loyalty_ledger l LEFT JOIN orders o ON o.store_id = l.store_id AND o.id = l.order_id
         WHERE l.store_id = ${storeId} AND l.customer_id = ${customerId}::uuid ORDER BY l.seq DESC LIMIT 200`.execute(tx);
      return r.rows.map((e) => ({ kind: e.kind, bucket: e.bucket, points: e.points, orderId: e.order_id, orderNumber: e.number === null ? null : Number(e.number), reason: e.reason, at: e.at, expiresAt: e.expires_at }));
    },
    async top(limit) {
      const r = await sql<{ customer_id: string; name: string; phone: string; available: string; pending: string }>`
        SELECT a.customer_id, c.name, c.phone, a.available::text AS available, a.pending::text AS pending
          FROM loyalty_accounts a JOIN customers c ON c.store_id = a.store_id AND c.id = a.customer_id
         WHERE a.store_id = ${storeId} AND c.erased_at IS NULL AND (a.available <> 0 OR a.pending <> 0) ORDER BY a.available DESC, a.customer_id LIMIT ${limit}`.execute(tx);
      return r.rows.map((t) => ({ customerId: t.customer_id, name: t.name, phone: t.phone, available: t.available, pending: t.pending }));
    },
    async expirable(now, limit) {
      // The customers with something past its date, their accounts locked so nothing is spent while it is worked out.
      const accounts = await sql<{ customer_id: string }>`
        SELECT a.customer_id FROM loyalty_accounts a
         WHERE a.store_id = ${storeId} AND a.available > 0 AND EXISTS (SELECT 1 FROM loyalty_ledger l WHERE l.store_id = a.store_id AND l.customer_id = a.customer_id AND l.expires_at <= ${now}::timestamptz)
         ORDER BY a.customer_id LIMIT ${limit} FOR UPDATE OF a`.execute(tx);
      const lots: { customerId: string; points: bigint }[] = [];
      for (const { customer_id: customerId } of accounts.rows) {
        const rows = await sql<{ points: string; expires_at: Date | null }>`
          SELECT points::text AS points, expires_at FROM loyalty_ledger WHERE store_id = ${storeId} AND customer_id = ${customerId}::uuid AND bucket = 'available' ORDER BY seq`.execute(tx);
        const points = expiredUnspent(rows.rows.map((r) => ({ points: BigInt(r.points), expiresAt: r.expires_at })), now);
        if (points > 0n) lots.push({ customerId, points });
      }
      return lots;
    },
    async completedBefore(customerId, orderId) {
      return (await sql`SELECT 1 FROM orders o WHERE o.store_id = ${storeId} AND o.customer_id = ${customerId}::uuid AND o.id <> ${orderId}::uuid AND o.status = 'completed'
                          AND o.number < (SELECT number FROM orders WHERE store_id = ${storeId} AND id = ${orderId}::uuid) LIMIT 1`.execute(tx)).rows.length > 0;
    },
    async audit(action, entityId, who, at) {
      await sql`
        INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, entity_id, details, created_at)
        VALUES (${storeId}, gen_random_uuid(), ${ISO_ID.test(who.id) ? who.id : null}::uuid, ${AUDIT_KINDS.includes(who.kind) ? who.kind : 'worker'}, ${action}, 'loyalty', ${ISO_ID.test(entityId) ? entityId : null}::uuid, '{}'::jsonb, ${at}::timestamptz)`.execute(tx);
    },
  };
}

export function createPostgresLoyalty(db: Database): LoyaltyRepository {
  return {
    inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn(loyaltyMethods(tx, storeId))),
    async storesWithWork(now) {
      return db.withPlatform(async (tx) =>
        (await sql<{ store_id: string }>`SELECT store_id FROM loyalty_orders WHERE open UNION SELECT store_id FROM loyalty_ledger WHERE expires_at <= ${now}::timestamptz`.execute(tx)).rows.map((r) => r.store_id),
      );
    },
  };
}
