import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import { CARD_MAIL_ATTEMPTS } from '../application/service.ts';
import type { GiftCardRepository, GiftCardTx } from '../application/ports.ts';
import type { CardEntry, CardStatus, CardView } from '../domain/types.ts';

interface CardRow {
  readonly id: string;
  readonly last4: string;
  readonly initial_minor: string;
  readonly balance_minor: string;
  readonly currency: string;
  readonly status: CardStatus;
  readonly expires_at: Date | null;
  readonly note: string;
  readonly customer_id: string | null;
  readonly customer_name: string | null;
  readonly order_id: string | null;
  readonly created_at: Date;
}

const viewOf = (r: CardRow): CardView => ({ id: r.id, last4: r.last4, initialMinor: r.initial_minor, balanceMinor: r.balance_minor, currency: r.currency, status: r.status, expiresAt: r.expires_at, note: r.note, customerId: r.customer_id, customerName: r.customer_name ?? '', orderId: r.order_id, createdAt: r.created_at });

const ISO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const AUDIT_KINDS = ['owner', 'staff', 'ai_job', 'platform_admin', 'app', 'account', 'worker', 'api_key'];

function giftCardMethods(tx: Tx, storeId: string): GiftCardTx {
  const select = sql`
    SELECT g.id, g.last4, g.initial_minor::text AS initial_minor, g.balance_minor::text AS balance_minor, g.currency, g.status, g.expires_at, g.note, g.customer_id,
           c.name AS customer_name, g.order_id, g.created_at
      FROM gift_cards g LEFT JOIN customers c ON c.store_id = g.store_id AND c.id = g.customer_id`;
  return {
    async currency() {
      const r = await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx);
      const currency = r.rows[0]?.currency;
      if (currency === undefined) throw new AppError('internal', 'giftcards.currency_missing');
      return currency;
    },
    async insertCard(card, who) {
      const made = await sql`
        INSERT INTO gift_cards (store_id, id, code_hash, last4, code_sealed, initial_minor, balance_minor, currency, expires_at, note, customer_id, order_id, order_line_id, unit_index, mail_state, created_at)
        VALUES (${storeId}, ${card.id}::uuid, ${card.codeHash}, ${card.last4}, ${card.codeSealed}, ${card.initialMinor.toString()}::bigint, ${card.initialMinor.toString()}::bigint, ${card.currency},
                ${card.expiresAt}::timestamptz, ${card.note}, ${card.customerId}::uuid, ${card.orderId}::uuid, ${card.orderLineId}::uuid, ${card.unitIndex}::integer, ${card.mailDue ? 'due' : 'none'}, ${card.at}::timestamptz)
        ON CONFLICT (store_id, order_line_id, unit_index) DO NOTHING
        RETURNING id`.execute(tx);
      if (made.rows.length === 0) {
        await sql`UPDATE gift_cards SET status = 'active', disabled_reason = '' WHERE store_id = ${storeId} AND order_line_id = ${card.orderLineId}::uuid AND unit_index = ${card.unitIndex}::integer AND status = 'disabled' AND disabled_reason = 'order'`.execute(tx);
        return false;
      }
      await sql`
        INSERT INTO gift_card_ledger (store_id, gift_card_id, kind, amount_minor, order_id, actor_kind, actor_id, at)
        VALUES (${storeId}, ${card.id}::uuid, 'issue', ${card.initialMinor.toString()}::bigint, ${card.orderId}::uuid, ${who.kind}, ${who.id}, ${card.at}::timestamptz)`.execute(tx);
      return true;
    },
    async cards(limit) {
      const r = await sql<CardRow>`${select} WHERE g.store_id = ${storeId} ORDER BY g.created_at DESC, g.id LIMIT ${limit}`.execute(tx);
      return r.rows.map(viewOf);
    },
    async card(id) {
      const row = (await sql<CardRow>`${select} WHERE g.store_id = ${storeId} AND g.id = ${id}::uuid`.execute(tx)).rows[0];
      if (row === undefined) return undefined;
      const entries = await sql<{ kind: CardEntry['kind']; amount_minor: string; order_id: string | null; number: string | null; actor_kind: string; actor_id: string; at: Date }>`
        SELECT l.kind, l.amount_minor::text AS amount_minor, l.order_id, o.number::text AS number, l.actor_kind, l.actor_id, l.at
          FROM gift_card_ledger l LEFT JOIN orders o ON o.store_id = l.store_id AND o.id = l.order_id
         WHERE l.store_id = ${storeId} AND l.gift_card_id = ${id}::uuid ORDER BY l.seq`.execute(tx);
      return { ...viewOf(row), entries: entries.rows.map((e) => ({ kind: e.kind, amountMinor: e.amount_minor, orderId: e.order_id, orderNumber: e.number === null ? null : Number(e.number), actor: { kind: e.actor_kind, id: e.actor_id }, at: e.at })) };
    },
    async disable(id) {
      const r = await sql`UPDATE gift_cards SET status = 'disabled', disabled_reason = 'merchant', mail_state = CASE mail_state WHEN 'due' THEN 'none' ELSE mail_state END WHERE store_id = ${storeId} AND id = ${id}::uuid AND (status = 'active' OR disabled_reason <> 'merchant') RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },
    async customerExists(id) {
      return (await sql`SELECT 1 FROM customers WHERE store_id = ${storeId} AND id = ${id}::uuid AND erased_at IS NULL`.execute(tx)).rows.length > 0;
    },
    async products() {
      const r = await sql<{ product_id: string; title_ar: string; title_en: string }>`
        SELECT g.product_id, p.title_ar, p.title_en FROM gift_card_products g JOIN catalog_products p ON p.store_id = g.store_id AND p.id = g.product_id
         WHERE g.store_id = ${storeId} ORDER BY g.created_at, g.product_id`.execute(tx);
      return r.rows.map((p) => ({ productId: p.product_id, titleAr: p.title_ar, titleEn: p.title_en }));
    },
    async markProduct(productId, at) {
      const r = await sql`
        INSERT INTO gift_card_products (store_id, product_id, created_at) SELECT store_id, id, ${at}::timestamptz FROM catalog_products WHERE store_id = ${storeId} AND id = ${productId}::uuid
        ON CONFLICT (store_id, product_id) DO UPDATE SET product_id = EXCLUDED.product_id RETURNING product_id`.execute(tx);
      return r.rows.length > 0;
    },
    async unmarkProduct(productId) {
      return (await sql`DELETE FROM gift_card_products WHERE store_id = ${storeId} AND product_id = ${productId}::uuid RETURNING product_id`.execute(tx)).rows.length > 0;
    },
    async orderCards(orderId) {
      const paid = await sql<{ id: string; last4: string; amount_minor: string; returned_minor: string }>`
        SELECT g.id, g.last4, t.amount_minor::text AS amount_minor, t.returned_minor::text AS returned_minor
          FROM order_gift_tenders t JOIN gift_cards g ON g.store_id = t.store_id AND g.id = t.gift_card_id WHERE t.store_id = ${storeId} AND t.order_id = ${orderId}::uuid ORDER BY g.id`.execute(tx);
      const bought = await sql<{ id: string; last4: string; initial_minor: string; balance_minor: string; status: CardStatus }>`
        SELECT id, last4, initial_minor::text AS initial_minor, balance_minor::text AS balance_minor, status FROM gift_cards WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid ORDER BY order_line_id, unit_index`.execute(tx);
      return {
        paid: paid.rows.map((p) => ({ cardId: p.id, last4: p.last4, amountMinor: p.amount_minor, returnedMinor: p.returned_minor })),
        bought: bought.rows.map((b) => ({ cardId: b.id, last4: b.last4, initialMinor: b.initial_minor, balanceMinor: b.balance_minor, status: b.status })),
      };
    },
    async boughtUnits(orderId) {
      const order = (
        await sql<{ payment_status: string; status: string; customer_id: string | null; contact_email: string; currency: string }>`
          SELECT payment_status, status, customer_id, contact_email, currency FROM orders WHERE store_id = ${storeId} AND id = ${orderId}::uuid FOR UPDATE`.execute(tx)
      ).rows[0];
      if (order === undefined || order.payment_status !== 'collected' || ['cancelled', 'returned', 'rejected', 'expired'].includes(order.status)) return [];
      const lines = await sql<{ id: string; quantity: number; unit_price_minor: string }>`
        SELECT l.id, l.quantity, l.unit_price_minor::text AS unit_price_minor FROM order_gift_lines g JOIN order_lines l ON l.store_id = g.store_id AND l.id = g.line_id
         WHERE g.store_id = ${storeId} AND g.order_id = ${orderId}::uuid ORDER BY l.position`.execute(tx);
      return lines.rows.flatMap((l) =>
        BigInt(l.unit_price_minor) <= 0n ? [] : Array.from({ length: l.quantity }, (_, unitIndex) => ({ lineId: l.id, unitIndex, valueMinor: BigInt(l.unit_price_minor), customerId: order.customer_id, email: order.contact_email, currency: order.currency })),
      );
    },
    async sealedOfOrder(orderId) {
      const r = await sql<{ id: string; code_sealed: string; initial_minor: string; currency: string }>`
        SELECT id, code_sealed, initial_minor::text AS initial_minor, currency FROM gift_cards
         WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid AND status = 'active' AND code_sealed IS NOT NULL ORDER BY order_line_id, unit_index`.execute(tx);
      return r.rows.map((c) => ({ id: c.id, sealed: c.code_sealed, initialMinor: BigInt(c.initial_minor), currency: c.currency }));
    },
    async paidByCards(orderId) {
      const r = await sql<{ paid: string }>`SELECT coalesce(sum(amount_minor - returned_minor), 0)::text AS paid FROM order_gift_tenders WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid`.execute(tx);
      return BigInt(r.rows[0]?.paid ?? '0');
    },
    async dueMails(limit) {
      const r = await sql<{ id: string; order_id: string; number: string; contact_email: string; language: 'ar' | 'en'; name: string; code_sealed: string; initial_minor: string; currency: string }>`
        SELECT g.id, g.order_id, o.number::text AS number, o.contact_email, o.language, s.name, g.code_sealed, g.initial_minor::text AS initial_minor, g.currency
          FROM gift_cards g JOIN orders o ON o.store_id = g.store_id AND o.id = g.order_id CROSS JOIN current_store() s
         WHERE g.store_id = ${storeId} AND g.mail_state = 'due' AND g.code_sealed IS NOT NULL AND o.contact_email <> '' ORDER BY g.created_at, g.id LIMIT ${limit}`.execute(tx);
      return r.rows.map((m) => ({ id: m.id, orderId: m.order_id, orderNumber: Number(m.number), to: m.contact_email, locale: m.language, storeName: m.name, sealed: m.code_sealed, initialMinor: BigInt(m.initial_minor), currency: m.currency }));
    },
    async markMail(id, sent) {
      await sql`UPDATE gift_cards SET mail_attempts = mail_attempts + 1,
                  mail_state = CASE WHEN ${sent} THEN 'sent' WHEN mail_attempts + 1 >= ${CARD_MAIL_ATTEMPTS} THEN 'failed' ELSE 'due' END
                 WHERE store_id = ${storeId} AND id = ${id}::uuid AND mail_state = 'due'`.execute(tx);
    },
    async audit(action, entityId, who, at) {
      await sql`
        INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, entity_id, details, created_at)
        VALUES (${storeId}, gen_random_uuid(), ${ISO_ID.test(who.id) ? who.id : null}::uuid, ${AUDIT_KINDS.includes(who.kind) ? who.kind : 'worker'}, ${action}, 'gift_card', ${entityId}::uuid, '{}'::jsonb, ${at}::timestamptz)`.execute(tx);
    },
  };
}

export function createPostgresGiftCards(db: Database): GiftCardRepository {
  return {
    inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn(giftCardMethods(tx, storeId))),
    async storesWithDueMail() {
      return db.withPlatform(async (tx) => (await sql<{ store_id: string }>`SELECT DISTINCT store_id FROM gift_cards WHERE mail_state = 'due'`.execute(tx)).rows.map((r) => r.store_id));
    },
    async orderOfToken(subdomain, token) {
      const store = await db.resolveStore(subdomain);
      if (store === undefined || token.length > 64) return undefined;
      const order = await db.withStore(store.id, async (tx) => (await sql<{ id: string }>`SELECT id FROM orders WHERE store_id = ${store.id} AND tracking_token = ${token}`.execute(tx)).rows[0]);
      return order === undefined ? undefined : { storeId: store.id, orderId: order.id };
    },
  };
}
