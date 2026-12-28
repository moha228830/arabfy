// A segment's rule as SQL (spec 18.6, CUS-4): the same conditions `matchesSegment` reads, written for the list.
// The query that uses it names the customer `c` and the orders' totals `s` (see CUSTOMER_STATS).
import { sql, type RawBuilder } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { parseRules, type SegmentRules } from '../domain/segments.ts';

/** The orders of a customer, summed in the query: nothing about them is stored on the customer. */
export const CUSTOMER_STATS = sql`
  LEFT JOIN LATERAL (
    SELECT count(*)::integer AS orders_count,
           coalesce(sum(o.total_minor) FILTER (WHERE o.status NOT IN ('rejected', 'expired', 'cancelled', 'returned')), 0)::text AS spent_minor,
           max(o.created_at) AS last_order_at
      FROM orders o WHERE o.store_id = c.store_id AND o.customer_id = c.id
  ) s ON true`;

export function rulesCondition(rules: SegmentRules): RawBuilder<unknown> {
  const parts: RawBuilder<unknown>[] = [sql`true`];
  if (rules.ordersMin !== undefined) parts.push(sql`s.orders_count >= ${rules.ordersMin}`);
  if (rules.ordersMax !== undefined) parts.push(sql`s.orders_count <= ${rules.ordersMax}`);
  if (rules.spentMinMinor !== undefined) parts.push(sql`s.spent_minor::bigint >= ${rules.spentMinMinor.toString()}::bigint`);
  if (rules.spentMaxMinor !== undefined) parts.push(sql`s.spent_minor::bigint <= ${rules.spentMaxMinor.toString()}::bigint`);
  if (rules.lastOrderBefore !== undefined) parts.push(sql`s.last_order_at < ${rules.lastOrderBefore}::timestamptz`);
  if (rules.lastOrderAfter !== undefined) parts.push(sql`s.last_order_at > ${rules.lastOrderAfter}::timestamptz`);
  if (rules.tag !== undefined) parts.push(sql`EXISTS (SELECT 1 FROM unnest(c.tags) AS t WHERE lower(btrim(t)) = ${rules.tag.trim().toLowerCase()})`);
  if (rules.city !== undefined) {
    parts.push(sql`EXISTS (SELECT 1 FROM customer_addresses a WHERE a.store_id = c.store_id AND a.customer_id = c.id AND lower(btrim(a.city)) = ${rules.city.trim().toLowerCase()})`);
  }
  return sql.join(parts, sql` AND `);
}

/** The condition of a store's saved segment, for another module's query of customers (campaigns), or undefined when there is no such segment. */
export async function segmentConditionOf(tx: Tx, storeId: string, segmentId: string): Promise<RawBuilder<unknown> | undefined> {
  const r = await sql<{ rules: unknown }>`SELECT rules FROM customer_segments WHERE store_id = ${storeId} AND id = ${segmentId}`.execute(tx);
  return r.rows[0] === undefined ? undefined : rulesCondition(parseRules(r.rows[0].rules));
}
