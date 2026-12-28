// The one change of an order after it is made (spec 18.15): a line added by the offer, in one transaction with the order
// locked. The stock is reserved as for any line, the order's money moves by what the engine priced, under the one
// action the database's guard lets through (migration 0213), and the change is written in history, audit and the outbox.
import { sql } from 'kysely';
import { AppError } from '../../../kernel/errors.ts';
import { appendEvent } from '../../../kernel/events/append.ts';
import type { Tx } from '../../../kernel/db/index.ts';
import { newId } from '../../../kernel/ids.ts';
import type { AddedLine, OfferOrder } from '../application/ports.ts';

async function reserve(tx: Tx, orderId: string, line: AddedLine, at: Date): Promise<void> {
  try {
    await sql`SELECT * FROM stock_reserve(${orderId}::uuid, NULL::uuid, ${[line.variantId]}::uuid[], ${[line.quantity]}::integer[], 'shopper', 'offer', ${at}::timestamptz)`.execute(tx);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('catalog.out_of_stock')) throw new AppError('conflict', 'offers.not_available', { cause: error });
    throw error;
  }
}

export async function addOfferLine(tx: Tx, storeId: string, order: OfferOrder, line: AddedLine, at: Date): Promise<void> {
  await reserve(tx, order.id, line, at);
  await sql`
    INSERT INTO order_lines (store_id, id, order_id, position, variant_id, product_id, quantity, unit_price_minor, line_total_minor,
                             title_ar, title_en, variant_title_ar, variant_title_en, sku, addons, addons_minor, note, unit_ar, unit_en, discount_share_minor, taxable_minor, tax_minor, tax_exempt)
    SELECT ${storeId}, ${line.lineId}, ${order.id}, coalesce(max(position), -1) + 1, ${line.variantId}, ${line.productId}, ${line.quantity},
           ${line.unitPriceMinor.toString()}::bigint, ${line.lineTotalMinor.toString()}::bigint, ${line.titleAr}, ${line.titleEn}, ${line.variantTitleAr}, ${line.variantTitleEn}, ${line.sku},
           '[]'::jsonb, 0, '', ${line.unitAr}, ${line.unitEn}, ${line.discountShareMinor.toString()}::bigint, ${line.taxableMinor.toString()}::bigint, ${line.taxMinor.toString()}::bigint, ${line.taxExempt}
      FROM order_lines WHERE store_id = ${storeId} AND order_id = ${order.id}`.execute(tx);
  await sql`SELECT set_config('app.order_action', 'offer_add', true), set_config('app.order_actor_kind', 'shopper', true), set_config('app.order_actor_id', 'offer', true)`.execute(tx);
  // Every amount moves by what the engine priced; the delivery and cash fees stay.
  const moved = await sql<{ version: number }>`
    UPDATE orders SET subtotal_minor = subtotal_minor + ${line.lineTotalMinor.toString()}::bigint,
           discount_minor = discount_minor + ${line.discountMinor.toString()}::bigint,
           tax_lines_minor = tax_lines_minor + ${line.taxMinor.toString()}::bigint,
           tax_minor = tax_minor + ${line.taxMinor.toString()}::bigint,
           tax_added_minor = tax_added_minor + ${line.taxAddedMinor.toString()}::bigint,
           total_minor = total_minor + ${(line.lineTotalMinor - line.discountMinor + line.taxAddedMinor).toString()}::bigint
     WHERE store_id = ${storeId} AND id = ${order.id}
    RETURNING version`.execute(tx);
  await sql`SELECT set_config('app.order_action', '', true)`.execute(tx);
  await sql`
    INSERT INTO order_status_history (store_id, order_id, at, actor_kind, actor_id, machine, from_status, to_status, action)
    VALUES (${storeId}, ${order.id}, ${at}, 'shopper', 'offer', 'order', ${order.status}, ${order.status}, 'offer_add')`.execute(tx);
  await sql`
    INSERT INTO audit_log (store_id, id, actor_id, action, entity_type, entity_id, details, created_at)
    VALUES (${storeId}, ${newId()}, NULL, 'order.offer_added', 'order', ${order.id}, '{}'::jsonb, ${at})`.execute(tx);
  await appendEvent(tx, { type: 'order.line_added', entityType: 'order', entityId: order.id, entityVersion: moved.rows[0]?.version ?? 1, payload: { orderId: order.id } }, { now: () => at });
}
