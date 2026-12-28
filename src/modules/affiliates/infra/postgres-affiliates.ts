import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { AffiliateRepository, AffiliateTx } from '../application/ports.ts';
import type { AffiliateView } from '../domain/types.ts';

const ISO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const AUDIT_KINDS = ['owner', 'staff', 'ai_job', 'platform_admin', 'app', 'account', 'worker', 'api_key'];

interface Row {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly email: string;
  readonly code: string;
  readonly rate_percent: string;
  readonly enabled: boolean;
  readonly has_page: boolean;
  readonly created_at: Date;
}

const viewOf = (r: Row): AffiliateView => ({ id: r.id, name: r.name, phone: r.phone, email: r.email, code: r.code, ratePercent: r.rate_percent, enabled: r.enabled, hasPage: r.has_page, createdAt: r.created_at });

function methods(tx: Tx, storeId: string): AffiliateTx {
  const columns = sql`id, name, phone, email, code, trim_scale(rate_percent)::text AS rate_percent, enabled, page_token_hash IS NOT NULL AS has_page, created_at`;
  return {
    async currency() {
      const currency = (await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx)).rows[0]?.currency;
      if (currency === undefined) throw new AppError('internal', 'affiliates.currency_missing');
      return currency;
    },
    async settings() {
      const r = (await sql<{ cookie_days: number; return_window_days: number }>`SELECT cookie_days, return_window_days FROM affiliate_settings WHERE store_id = ${storeId}`.execute(tx)).rows[0];
      return r === undefined ? undefined : { cookieDays: r.cookie_days, returnWindowDays: r.return_window_days };
    },
    async saveSettings(s, at) {
      await sql`INSERT INTO affiliate_settings (store_id, cookie_days, return_window_days, updated_at) VALUES (${storeId}, ${s.cookieDays}, ${s.returnWindowDays}, ${at}::timestamptz)
                ON CONFLICT (store_id) DO UPDATE SET cookie_days = EXCLUDED.cookie_days, return_window_days = EXCLUDED.return_window_days, updated_at = EXCLUDED.updated_at`.execute(tx);
    },
    async affiliates() {
      return (await sql<Row>`SELECT ${columns} FROM affiliates WHERE store_id = ${storeId} AND deleted_at IS NULL ORDER BY created_at, id`.execute(tx)).rows.map(viewOf);
    },
    async affiliate(id, lock) {
      const row = (await sql<Row>`SELECT ${columns} FROM affiliates WHERE store_id = ${storeId} AND id = ${id}::uuid AND deleted_at IS NULL ${lock === true ? sql`FOR UPDATE` : sql``}`.execute(tx)).rows[0];
      return row === undefined ? undefined : viewOf(row);
    },
    async insert(id, a, at) {
      await sql`INSERT INTO affiliates (store_id, id, name, phone, email, code, rate_percent, enabled, created_at)
                VALUES (${storeId}, ${id}::uuid, ${a.name}, ${a.phone}, ${a.email}, ${a.code}, ${a.ratePercent}::numeric, ${a.enabled}, ${at}::timestamptz)`.execute(tx);
    },
    async update(id, a) {
      await sql`UPDATE affiliates SET name = ${a.name}, phone = ${a.phone}, email = ${a.email}, code = ${a.code}, rate_percent = ${a.ratePercent}::numeric, enabled = ${a.enabled}
                 WHERE store_id = ${storeId} AND id = ${id}::uuid AND deleted_at IS NULL`.execute(tx);
    },
    async codeTaken(code, except) {
      return (await sql`SELECT 1 FROM affiliates WHERE store_id = ${storeId} AND code = ${code} AND deleted_at IS NULL AND (${except ?? null}::uuid IS NULL OR id <> ${except ?? null}::uuid)`.execute(tx)).rows.length > 0;
    },
    async erase(id, at) {
      await sql`UPDATE affiliates SET name = '—', phone = '', email = '', enabled = false, page_token_hash = NULL, deleted_at = ${at}::timestamptz WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      await sql`DELETE FROM affiliate_carts WHERE store_id = ${storeId} AND affiliate_id = ${id}::uuid`.execute(tx);
    },
    async setPageToken(id, hash) {
      await sql`UPDATE affiliates SET page_token_hash = ${hash} WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
    },
    async orders(affiliateId) {
      const r = await sql<{ affiliate_id: string; order_id: string; number: string; placed_at: Date; currency: string; kept: string; rate_percent: string; self_referral: boolean; status: string; completed_at: Date | null; paid: string }>`
        SELECT a.affiliate_id, a.order_id, o.number::text AS number, o.created_at AS placed_at, o.currency, m27a_order_kept(o.store_id, o.id)::text AS kept,
               trim_scale(a.rate_percent)::text AS rate_percent, a.self_referral, o.status,
               CASE WHEN o.status = 'completed' THEN (SELECT max(h.at) FROM order_status_history h WHERE h.store_id = o.store_id AND h.order_id = o.id AND h.machine = 'order' AND h.to_status = 'completed') END AS completed_at,
               coalesce((SELECT sum(p.amount_minor) FROM affiliate_payout_lines p WHERE p.store_id = a.store_id AND p.order_id = a.order_id), 0)::text AS paid
          FROM affiliate_orders a JOIN orders o ON o.store_id = a.store_id AND o.id = a.order_id
         WHERE a.store_id = ${storeId} AND (${affiliateId ?? null}::uuid IS NULL OR a.affiliate_id = ${affiliateId ?? null}::uuid) ORDER BY o.number DESC`.execute(tx);
      return r.rows.map((o) => ({ affiliateId: o.affiliate_id, orderId: o.order_id, orderNumber: Number(o.number), placedAt: o.placed_at, currency: o.currency, keptMinor: BigInt(o.kept), ratePercent: o.rate_percent, selfReferral: o.self_referral, ended: ['rejected', 'expired', 'cancelled', 'returned'].includes(o.status), completedAt: o.completed_at, paidMinor: BigInt(o.paid) }));
    },
    async clicks(affiliateId) {
      const r = await sql<{ affiliate_id: string; n: string }>`SELECT affiliate_id, sum(clicks)::text AS n FROM affiliate_clicks WHERE store_id = ${storeId} AND (${affiliateId ?? null}::uuid IS NULL OR affiliate_id = ${affiliateId ?? null}::uuid) GROUP BY affiliate_id`.execute(tx);
      return new Map(r.rows.map((c) => [c.affiliate_id, Number(c.n)]));
    },
    async payouts(affiliateId) {
      const r = await sql<{ id: string; reference: string; paid_on: string; amount_minor: string; currency: string }>`
        SELECT id, reference, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, amount_minor::text AS amount_minor, currency FROM affiliate_payouts WHERE store_id = ${storeId} AND affiliate_id = ${affiliateId}::uuid ORDER BY at DESC, id`.execute(tx);
      return r.rows.map((p) => ({ id: p.id, reference: p.reference, paidOn: p.paid_on, amountMinor: p.amount_minor, currency: p.currency }));
    },
    async insertPayout(p, lines) {
      await sql`INSERT INTO affiliate_payouts (store_id, id, affiliate_id, reference, paid_on, amount_minor, currency, created_by, at)
                VALUES (${storeId}, ${p.id}::uuid, ${p.affiliateId}::uuid, ${p.reference}, ${p.paidOn}::date, ${p.amountMinor}::bigint, ${p.currency}, ${p.by}, ${p.at}::timestamptz)`.execute(tx);
      for (const l of lines) await sql`INSERT INTO affiliate_payout_lines (store_id, payout_id, order_id, amount_minor) VALUES (${storeId}, ${p.id}::uuid, ${l.orderId}::uuid, ${l.amountMinor.toString()}::bigint)`.execute(tx);
    },
    async store() {
      const r = (await sql<{ name: string; subdomain: string }>`SELECT name, subdomain FROM current_store()`.execute(tx)).rows[0];
      return { name: r?.name ?? '', subdomain: r?.subdomain ?? '' };
    },
    async audit(action, entityId, who, at) {
      await sql`INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, entity_id, details, created_at)
                VALUES (${storeId}, gen_random_uuid(), ${ISO_ID.test(who.id) ? who.id : null}::uuid, ${AUDIT_KINDS.includes(who.kind) ? who.kind : 'worker'}, ${action}, 'affiliate', ${entityId}::uuid, '{}'::jsonb, ${at}::timestamptz)`.execute(tx);
    },
  };
}

export function createPostgresAffiliates(db: Database): AffiliateRepository {
  return {
    inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn(methods(tx, storeId))),
    async ofPageToken(hash) {
      const row = await db.withPlatform(async (tx) => (await sql<{ store_id: string; id: string }>`SELECT store_id, id FROM affiliates WHERE page_token_hash = ${hash}`.execute(tx)).rows[0]);
      return row === undefined ? undefined : { storeId: row.store_id, affiliateId: row.id };
    },
    async visit(storeId, code, count, at) {
      return db.withStore(storeId, async (tx) => {
        const found = (
          await sql<{ id: string; cookie_days: number }>`
            SELECT a.id, coalesce(s.cookie_days, 30) AS cookie_days FROM affiliates a LEFT JOIN affiliate_settings s ON s.store_id = a.store_id
             WHERE a.store_id = ${storeId} AND a.code = ${code} AND a.enabled AND a.deleted_at IS NULL`.execute(tx)
        ).rows[0];
        if (found === undefined) return undefined;
        if (count) {
          await sql`INSERT INTO affiliate_clicks (store_id, affiliate_id, day, clicks) VALUES (${storeId}, ${found.id}::uuid, (${at}::timestamptz AT TIME ZONE 'UTC')::date, 1)
                    ON CONFLICT (store_id, affiliate_id, day) DO UPDATE SET clicks = affiliate_clicks.clicks + 1`.execute(tx);
        }
        return { cookieDays: found.cookie_days };
      });
    },
    async attachCart(storeId, cartTokenHash, code, seenAt, at) {
      await db.withStore(storeId, async (tx) => {
        await sql`
          INSERT INTO affiliate_carts (store_id, cart_id, affiliate_id, at)
          SELECT c.store_id, c.id, a.id, ${at}::timestamptz FROM carts c JOIN affiliates a ON a.store_id = c.store_id
           WHERE c.store_id = ${storeId} AND c.token_hash = ${cartTokenHash} AND a.code = ${code} AND a.enabled AND a.deleted_at IS NULL
             AND ${at}::timestamptz - ${seenAt}::timestamptz <= make_interval(days => coalesce((SELECT s.cookie_days FROM affiliate_settings s WHERE s.store_id = c.store_id), 30))
          ON CONFLICT (store_id, cart_id) DO UPDATE SET affiliate_id = EXCLUDED.affiliate_id, at = EXCLUDED.at`.execute(tx);
      });
    },
  };
}
