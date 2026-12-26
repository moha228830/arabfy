// The customers' statements on one store's transaction (row level security scopes every one of them to the
// store; the store id is written in them as well, so a plan can use the keys).
import { sql, type RawBuilder } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { asciiDigits } from '../../../kernel/phone.ts';
import type { CustomersTx, OrderSubject, SegmentRow } from '../application/ports.ts';
import type { RiskFacts } from '../domain/risk.ts';
import type { CustomerFacts } from '../domain/segments.ts';
import { CUSTOMER_STATS, rulesCondition } from './segment-sql.ts';
import { addressOf, customerOf, orderOf, type AddressDbRow, type CustomerDbRow, type OrderDbRow } from './rows.ts';

const COLUMNS = sql.raw(`c.id, c.phone, c.name, c.email, c.language, c.notes, c.tags, c.marketing_consent, c.marketing_consent_at,
  c.marketing_consent_source, c.erased_at, c.created_at, s.orders_count, s.spent_minor, s.last_order_at`);

interface SegmentDbRow {
  readonly id: string;
  readonly name: string;
  readonly rules: unknown;
  readonly created_at: Date;
}

const segmentOf = (row: SegmentDbRow): SegmentRow => ({ id: row.id, name: row.name, rules: row.rules, createdAt: row.created_at });

/** Wildcards a person typed mean themselves. */
const likeOf = (text: string): string => `%${text.replaceAll(/[\\%_]/gu, (c) => `\\${c}`)}%`;

export function customersMethods(tx: Tx, storeId: string): CustomersTx {
  return {
    async list(filter) {
      const conditions: RawBuilder<unknown>[] = [sql`c.store_id = ${storeId}`, sql`c.erased_at IS NULL`];
      if (filter.search !== undefined) {
        const digits = asciiDigits(filter.search).replaceAll(/\D/gu, '');
        const like = likeOf(filter.search);
        conditions.push(
          digits.length >= 3
            ? sql`(c.name ILIKE ${like} OR c.email ILIKE ${like} OR c.phone LIKE ${likeOf(digits)} OR c.phone LIKE ${likeOf(digits.replace(/^0+/u, ''))})`
            : sql`(c.name ILIKE ${like} OR c.email ILIKE ${like})`,
        );
      }
      if (filter.tag !== undefined) conditions.push(sql`EXISTS (SELECT 1 FROM unnest(c.tags) AS t WHERE lower(btrim(t)) = ${filter.tag.toLowerCase()})`);
      if (filter.segment !== undefined) conditions.push(rulesCondition(filter.segment));
      if (filter.after !== undefined) conditions.push(sql`(c.created_at, c.id) < (${filter.after.createdAt}::timestamptz, ${filter.after.id}::uuid)`);
      const r = await sql<CustomerDbRow>`
        SELECT ${COLUMNS} FROM customers c ${CUSTOMER_STATS}
         WHERE ${sql.join(conditions, sql` AND `)}
         ORDER BY c.created_at DESC, c.id DESC LIMIT ${filter.limit}`.execute(tx);
      return r.rows.map(customerOf);
    },

    async get(id) {
      const r = await sql<CustomerDbRow>`SELECT ${COLUMNS} FROM customers c ${CUSTOMER_STATS} WHERE c.store_id = ${storeId} AND c.id = ${id}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : customerOf(row);
    },

    async addresses(customerId) {
      const r = await sql<AddressDbRow>`
        SELECT id, city, line1, line2, notes, last_used_at FROM customer_addresses
         WHERE store_id = ${storeId} AND customer_id = ${customerId}::uuid ORDER BY last_used_at DESC, id`.execute(tx);
      return r.rows.map(addressOf);
    },

    async orders(customerId, limit) {
      const r = await sql<OrderDbRow>`
        SELECT id, number::text AS number, status, payment_method, total_minor::text AS total_minor, currency, created_at FROM orders
         WHERE store_id = ${storeId} AND customer_id = ${customerId}::uuid ORDER BY created_at DESC, id DESC LIMIT ${limit}`.execute(tx);
      return r.rows.map(orderOf);
    },

    async facts(customerId): Promise<CustomerFacts | undefined> {
      const r = await sql<CustomerDbRow & { cities: string[] }>`
        SELECT ${COLUMNS}, coalesce((SELECT array_agg(a.city) FROM customer_addresses a WHERE a.store_id = c.store_id AND a.customer_id = c.id), '{}') AS cities
          FROM customers c ${CUSTOMER_STATS} WHERE c.store_id = ${storeId} AND c.id = ${customerId}::uuid`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) return undefined;
      return { ordersCount: row.orders_count ?? 0, spentMinor: BigInt(row.spent_minor ?? '0'), lastOrderAt: row.last_order_at, tags: row.tags, cities: row.cities };
    },

    async patch(id, patch, at) {
      const sets: RawBuilder<unknown>[] = [sql`updated_at = ${at}::timestamptz`];
      if (patch.notes !== undefined) sets.push(sql`notes = ${patch.notes}`);
      if (patch.tags !== undefined) sets.push(sql`tags = ${[...patch.tags]}::text[]`);
      if (patch.consent !== undefined) {
        const { value, source } = patch.consent;
        sets.push(sql`marketing_consent = ${value}`, sql`marketing_consent_at = ${value === 'unknown' ? null : at}::timestamptz`, sql`marketing_consent_source = ${source}`);
      }
      const r = await sql`UPDATE customers SET ${sql.join(sets, sql`, `)} WHERE store_id = ${storeId} AND id = ${id}::uuid AND erased_at IS NULL RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async segments() {
      const r = await sql<SegmentDbRow>`SELECT id, name, rules, created_at FROM customer_segments WHERE store_id = ${storeId} ORDER BY created_at, id`.execute(tx);
      return r.rows.map(segmentOf);
    },

    async segment(id) {
      const r = await sql<SegmentDbRow>`SELECT id, name, rules, created_at FROM customer_segments WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : segmentOf(row);
    },

    async insertSegment(input, at) {
      const r = await sql<SegmentDbRow>`
        INSERT INTO customer_segments (store_id, name, rules, created_at, updated_at) VALUES (${storeId}, ${input.name}, ${JSON.stringify(input.rules)}::jsonb, ${at}::timestamptz, ${at}::timestamptz)
        RETURNING id, name, rules, created_at`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) throw new Error('the segment was not written');
      return segmentOf(row);
    },

    async updateSegment(id, input, at) {
      const r = await sql`
        UPDATE customer_segments SET name = ${input.name}, rules = ${JSON.stringify(input.rules)}::jsonb, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND id = ${id}::uuid RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async deleteSegment(id) {
      const r = await sql`DELETE FROM customer_segments WHERE store_id = ${storeId} AND id = ${id}::uuid RETURNING id`.execute(tx);
      return r.rows.length > 0;
    },

    async countMembers(rules) {
      const r = await sql<{ n: number }>`
        SELECT count(*)::integer AS n FROM customers c ${CUSTOMER_STATS} WHERE c.store_id = ${storeId} AND c.erased_at IS NULL AND ${rulesCondition(rules)}`.execute(tx);
      return r.rows[0]?.n ?? 0;
    },

    async segmentsOf(customerId, segments) {
      const inside: string[] = [];
      for (const segment of segments) {
        const r = await sql`
          SELECT 1 FROM customers c ${CUSTOMER_STATS} WHERE c.store_id = ${storeId} AND c.id = ${customerId}::uuid AND ${rulesCondition(segment.rules)}`.execute(tx);
        if (r.rows.length > 0) inside.push(segment.id);
      }
      return inside;
    },

    async orderSubject(orderId): Promise<OrderSubject | undefined> {
      const r = await sql<{ id: string; customer_id: string | null; payment_method: string; phone: string; created_at: Date; city: string | null; line1: string | null }>`
        SELECT o.id, o.customer_id, o.payment_method, o.phone, o.created_at, a.city, a.line1
          FROM orders o LEFT JOIN order_addresses a ON a.store_id = o.store_id AND a.order_id = o.id
         WHERE o.store_id = ${storeId} AND o.id = ${orderId}::uuid`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) return undefined;
      return { orderId: row.id, customerId: row.customer_id, cashOnDelivery: row.payment_method === 'cod', phone: row.phone, createdAt: row.created_at, city: row.city ?? '', line1: row.line1 ?? '' };
    },

    async riskFacts(subject): Promise<RiskFacts> {
      const mine = await sql<{ previous: number; completed: number; returned: number; refused: number; cancelled: number; pending: number }>`
        SELECT count(*)::integer AS previous,
               count(*) FILTER (WHERE o.status = 'completed')::integer AS completed,
               count(*) FILTER (WHERE o.status = 'returned')::integer AS returned,
               count(*) FILTER (WHERE o.status <> 'returned' AND EXISTS (
                 SELECT 1 FROM order_status_history h WHERE h.store_id = o.store_id AND h.order_id = o.id AND h.machine = 'fulfilment' AND h.to_status = 'delivery_failed'))::integer AS refused,
               count(*) FILTER (WHERE o.status = 'cancelled')::integer AS cancelled,
               count(*) FILTER (WHERE o.status = 'pending_confirmation')::integer AS pending
          FROM orders o
         WHERE o.store_id = ${storeId} AND o.customer_id = ${subject.customerId}::uuid AND o.id <> ${subject.orderId}::uuid AND o.created_at <= ${subject.createdAt}::timestamptz`.execute(tx);
      const shared = await sql<{ n: number }>`
        SELECT count(DISTINCT o2.customer_id)::integer AS n
          FROM order_addresses mine
          JOIN order_addresses a2 ON a2.store_id = mine.store_id AND m23_address_key(a2.city, a2.line1, a2.line2) = m23_address_key(mine.city, mine.line1, mine.line2)
          JOIN orders o2 ON o2.store_id = a2.store_id AND o2.id = a2.order_id
         WHERE mine.store_id = ${storeId} AND mine.order_id = ${subject.orderId}::uuid AND mine.city <> '—'
           AND o2.customer_id IS DISTINCT FROM ${subject.customerId}::uuid
           AND (o2.status = 'returned' OR EXISTS (
             SELECT 1 FROM order_status_history h WHERE h.store_id = o2.store_id AND h.order_id = o2.id AND h.machine = 'fulfilment' AND h.to_status = 'delivery_failed'))`.execute(tx);
      const m = mine.rows[0];
      return {
        previousOrders: m?.previous ?? 0,
        completed: m?.completed ?? 0,
        returned: m?.returned ?? 0,
        refused: m?.refused ?? 0,
        cancelled: m?.cancelled ?? 0,
        pendingOthers: m?.pending ?? 0,
        sharedAddressReturns: shared.rows[0]?.n ?? 0,
      };
    },
  };
}
