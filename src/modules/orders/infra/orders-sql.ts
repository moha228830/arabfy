// Reading and moving orders. The move is ONE update that names the action; the trigger of
// migration 0017 finds the row of the table of moves that fits, checks that this update
// says exactly what the row says, and writes the history. Anything else it refuses.
import { sql, type RawBuilder } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { OrdersTransaction } from '../application/ports.ts';
import { CONFIRM_LATE_HOURS } from '../domain/machines.ts';
import { methodsCollecting } from '../domain/payment-methods.ts';
import type { HistoryEntry } from '../domain/types.ts';
import { readShipments } from './shipments-sql.ts';
import { orderOf, summaryOf, type LineRow, type OrderRow, type ReturnRow, type SummaryRow } from './rows.ts';

type OrderMethods = Pick<OrdersTransaction, 'lockOrder' | 'order' | 'moveOrder' | 'recordReturn' | 'orders' | 'history' | 'collectionList'>;

/** The typed name folded by the function that folded the stored one, then its LIKE characters made plain (escape character !): "50%" and "_" mean what they say. */
function foldedLikePattern(text: string): RawBuilder<string> {
  return sql<string>`replace(replace(replace(catalog_search_normalize(${text}::text), '!', '!!'), '%', '!%'), '_', '!_')`;
}

function orderSelect(storeId: string): RawBuilder<unknown> {
  return sql`
    SELECT o.id, o.number::text AS number, o.channel, o.status, o.fulfilment_status, o.payment_status, o.payment_method, o.delivery_attempts, o.currency,
           o.subtotal_minor::text AS subtotal_minor, o.discount_minor::text AS discount_minor, o.delivery_minor::text AS delivery_minor,
           o.cod_fee_minor::text AS cod_fee_minor, o.total_minor::text AS total_minor,
           o.tax_registered, o.tax_rate, o.tax_inclusive, o.tax_minor::text AS tax_minor, o.tax_added_minor::text AS tax_added_minor, o.tax_lines_minor::text AS tax_lines_minor,
           o.tax_delivery_minor::text AS tax_delivery_minor, o.tax_cod_fee_minor::text AS tax_cod_fee_minor, o.tax_country, o.tax_number,
           o.seller_name_ar, o.seller_name_en, o.seller_address_ar, o.seller_address_en, o.zone_id, o.zone_name_ar, o.zone_name_en, o.zone_fee_minor::text AS zone_fee_minor,
           o.delivery_method_name_ar, o.delivery_method_name_en, o.delivery_rate_kind, o.fulfilment_mode, o.pickup_location_id, o.pickup_name_ar, o.pickup_name_en, o.pickup_address,
           to_char(o.slot_date, 'YYYY-MM-DD') AS slot_date, to_char(o.slot_starts, 'HH24:MI') AS slot_starts, to_char(o.slot_ends, 'HH24:MI') AS slot_ends,
           o.payment_method_name_ar, o.payment_method_name_en, o.coupon_id, o.phone, o.contact_name, o.contact_email,
           o.language, o.courier_name, o.courier_tracking, o.confirm_deadline, o.confirmed_at, o.completed_at, o.refund_minor::text AS refund_minor,
           o.refunded_at, o.restocked, o.version, o.created_at, o.updated_at, o.traffic_source, o.utm_source, o.utm_medium, o.utm_campaign, a.city, a.line1, a.line2, a.notes,
           coalesce((SELECT r.returns FROM order_phone_returns r WHERE r.store_id = o.store_id AND r.phone = o.phone), 0) AS phone_returns
      FROM orders o JOIN order_addresses a ON a.store_id = o.store_id AND a.order_id = o.id
     WHERE o.store_id = ${storeId}`;
}

export function orderMethods(tx: Tx, storeId: string, at: Date): OrderMethods {
  async function load(orderId: string, lock: boolean) {
    const head = await sql<OrderRow>`${orderSelect(storeId)} AND o.id = ${orderId}::uuid ${lock ? sql`FOR UPDATE OF o` : sql``}`.execute(tx);
    const row = head.rows[0];
    if (row === undefined) return undefined;
    const lines = await sql<LineRow>`
      SELECT id, variant_id, product_id, quantity, unit_price_minor::text AS unit_price_minor, line_total_minor::text AS line_total_minor,
             title_ar, title_en, variant_title_ar, variant_title_en, sku, addons, note, unit_ar, unit_en,
             discount_share_minor::text AS discount_share_minor, taxable_minor::text AS taxable_minor, tax_minor::text AS line_tax_minor, tax_exempt
        FROM order_lines WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid ORDER BY position`.execute(tx);
    const returned = await sql<ReturnRow>`
      SELECT kind, restocked, refund_minor::text AS refund_minor, reason, created_at FROM order_returns WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid`.execute(tx);
    return orderOf(row, lines.rows, returned.rows[0], await readShipments(tx, storeId, orderId, lock));
  }

  return {
    lockOrder: (orderId) => load(orderId, true),
    order: (orderId) => load(orderId, false),

    async moveOrder(move) {
      await sql`
        SELECT set_config('app.order_action', ${move.action}, true), set_config('app.order_reason', ${move.reason}, true), set_config('app.order_label', ${move.label ?? ''}, true),
               set_config('app.order_actor_kind', ${move.who.kind}, true), set_config('app.order_actor_id', ${move.who.id}, true)`.execute(tx);
      const refunds = move.refundedAt !== null;
      const courier = move.courier;
      const updated = await sql`
        UPDATE orders SET status = ${move.status}, fulfilment_status = ${move.fulfilment}, payment_status = ${move.payment}, delivery_attempts = ${move.attempts},
               refund_minor = CASE WHEN ${refunds}::boolean THEN total_minor ELSE refund_minor END,
               refunded_at = CASE WHEN ${refunds}::boolean THEN ${move.refundedAt}::timestamptz ELSE refunded_at END,
               restocked = ${move.restocked},
               courier_name = CASE WHEN ${courier !== null}::boolean THEN ${courier?.name ?? ''} ELSE courier_name END,
               courier_tracking = CASE WHEN ${courier !== null}::boolean THEN ${courier?.trackingNumber ?? ''} ELSE courier_tracking END
         WHERE store_id = ${storeId} AND id = ${move.orderId}::uuid`.execute(tx);
      // A stray update after this one names no action, and the database refuses it.
      await sql`SELECT set_config('app.order_action', '', true), set_config('app.order_reason', '', true), set_config('app.order_label', '', true)`.execute(tx);
      if (updated.numAffectedRows !== 1n) throw new Error('the order to move was not found');
    },

    async recordReturn(input) {
      await sql`
        INSERT INTO order_returns (store_id, id, order_id, kind, restocked, refund_minor, reason, created_at)
        VALUES (${storeId}, ${input.id}::uuid, ${input.orderId}::uuid, ${input.kind}, ${input.restocked}, ${input.refundMinor}::bigint, ${input.reason}, ${at}::timestamptz)`.execute(tx);
    },

    async orders(filter) {
      const where = sql`o.store_id = ${storeId}
        ${filter.status === undefined ? sql`` : sql`AND o.status = ${filter.status}`}
        ${filter.fulfilmentStatus === undefined ? sql`` : sql`AND o.fulfilment_status = ${filter.fulfilmentStatus}`}
        ${filter.paymentStatus === undefined ? sql`` : sql`AND o.payment_status = ${filter.paymentStatus}`}
        ${filter.phone === undefined ? sql`` : sql`AND o.phone = ${filter.phone}`}
        ${filter.number === undefined ? sql`` : sql`AND o.number = ${filter.number}`}
        ${filter.name === undefined ? sql`` : sql`AND catalog_search_normalize(o.contact_name) LIKE '%' || ${foldedLikePattern(filter.name)} || '%' ESCAPE '!'`}
        ${filter.createdFrom === undefined ? sql`` : sql`AND o.created_at >= ${filter.createdFrom}::timestamptz`}
        ${filter.createdBefore === undefined ? sql`` : sql`AND o.created_at < ${filter.createdBefore}::timestamptz`}
        ${filter.after === undefined ? sql`` : sql`AND (o.created_at, o.id) < (${filter.after.at}::timestamptz, ${filter.after.id}::uuid)`}
        ${filter.lateConfirm === true ? sql`AND o.status = 'pending_confirmation' AND o.created_at <= ${at}::timestamptz - make_interval(hours => ${CONFIRM_LATE_HOURS}::integer)` : sql``}
        ${filter.overdue === undefined ? sql`` : filter.overdue ? sql`AND (o.status = 'confirmed' AND o.updated_at <= ${at}::timestamptz - interval '7 days')` : sql`AND NOT (o.status = 'confirmed' AND o.updated_at <= ${at}::timestamptz - interval '7 days')`}`;
      // One row more than the page tells whether an older order is left, with no count of the whole list.
      const page = await sql<SummaryRow>`
        SELECT o.id, o.number::text AS number, o.status, o.fulfilment_status, o.payment_status, o.payment_method, o.currency, o.total_minor::text AS total_minor,
               o.contact_name, o.phone, (SELECT count(*) FROM order_lines l WHERE l.store_id = o.store_id AND l.order_id = o.id)::text AS item_count,
               (o.status = 'confirmed' AND o.updated_at <= ${at}::timestamptz - interval '7 days') AS overdue, o.created_at,
               to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
          FROM orders o WHERE ${where} ORDER BY o.created_at DESC, o.id DESC LIMIT ${filter.limit + 1}`.execute(tx);
      const shown = page.rows.slice(0, filter.limit);
      const last = shown.at(-1);
      return { items: shown.map(summaryOf), last: page.rows.length > filter.limit && last !== undefined ? { at: last.cursor_at, id: last.id } : undefined };
    },

    async history(orderId): Promise<readonly HistoryEntry[]> {
      const r = await sql<{ at: Date; actor_kind: string; actor_id: string; machine: 'order' | 'fulfilment' | 'payment'; from_status: string | null; to_status: string; action: string; reason: string }>`
        SELECT at, actor_kind, actor_id, machine, from_status, to_status, action, reason FROM order_status_history
         WHERE store_id = ${storeId} AND order_id = ${orderId}::uuid
         ORDER BY at, seq`.execute(tx);
      return r.rows.map((h) => ({ at: h.at, actorKind: h.actor_kind, actorId: h.actor_id, machine: h.machine, from: h.from_status, to: h.to_status, action: h.action, reason: h.reason }));
    },

    // The cash the courier is carrying: orders out for delivery that are paid on delivery and not yet collected.
    async collectionList() {
      const r = await sql<{ id: string; number: string; contact_name: string; phone: string; total_minor: string; currency: string }>`
        SELECT id, number::text AS number, contact_name, phone, total_minor::text AS total_minor, currency FROM orders
         WHERE store_id = ${storeId} AND status = 'confirmed' AND fulfilment_status = 'out_for_delivery' AND payment_method = ANY (${[...methodsCollecting('once_delivered')]}::text[]) AND payment_status = 'pending'
         ORDER BY number`.execute(tx);
      const currencies = new Set(r.rows.map((o) => o.currency));
      return {
        currency: currencies.size === 1 ? (r.rows[0]?.currency ?? null) : null,
        totalDueMinor: r.rows.reduce((sum, o) => sum + BigInt(o.total_minor), 0n).toString(),
        orders: r.rows.map((o) => ({ id: o.id, number: Number(o.number), customerName: o.contact_name, phone: o.phone, dueMinor: o.total_minor, currency: o.currency })),
      };
    },
  };
}
