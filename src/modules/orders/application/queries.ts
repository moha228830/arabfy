// Reading orders for the merchant (spec 10.5): the list, one order with what it may do
// now, its history, and the daily tools: the WhatsApp link, the printed sheet and the
// list of cash still to collect.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { normalizePhoneFor } from '../../../kernel/phone.ts';
import { formatMoney, money } from '../../../kernel/money/money.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import type { FulfilmentStatus, OrderStatus } from '../domain/machines.ts';
import type { CollectionList, HistoryEntry, Language, OrderDetail, OrderFilter, OrderPage, OrderSheet, OrderView, WhatsappLink } from '../domain/types.ts';
import { detailOf } from './actions.ts';
import { asActor, knownOrderId, type OrdersContext } from './context.ts';
import { decodeCursor, encodeCursor } from './page-cursor.ts';

export const MAX_PAGE = 100;
const DEFAULT_PAGE = 50;

export interface ListOrdersInput extends Partial<Omit<OrderFilter, 'limit' | 'after'>> {
  readonly limit?: number | undefined;
  /** The `next` of the page before. */
  readonly after?: string | undefined;
}

export async function listOrders(ctx: OrdersContext, actor: Actor | undefined, input: ListOrdersInput = {}): Promise<OrderPage> {
  const limit = input.limit ?? DEFAULT_PAGE;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE) throw new AppError('invalid', 'orders.page_invalid');
  const after = input.after === undefined ? undefined : decodeCursor(input.after);
  return asActor(ctx, actor, 'read_orders', async (tx) => {
    // A phone is looked up the way it is stored, whatever way the merchant wrote it.
    const phone = input.phone === undefined ? undefined : normalizePhoneFor(input.phone, await tx.currency());
    if (input.phone !== undefined && phone === null) return { items: [], next: undefined, limit };
    const page = await tx.orders({ ...input, phone: phone ?? undefined, after, limit });
    return { items: page.items, next: page.last === undefined ? undefined : encodeCursor(page.last), limit };
  });
}

function readOrder<T>(ctx: OrdersContext, actor: Actor | undefined, orderId: string, fn: (order: OrderView, at: Date) => T): Promise<T> {
  return asActor(ctx, actor, 'read_orders', async (tx, _who, at) => {
    const order = await tx.order(knownOrderId(orderId));
    if (order === undefined) throw new AppError('not_found', 'orders.not_found');
    return fn(order, at);
  });
}

export function getOrder(ctx: OrdersContext, actor: Actor | undefined, orderId: string): Promise<OrderDetail> {
  return readOrder(ctx, actor, orderId, (order, at) => detailOf(order, at));
}

export function orderHistory(ctx: OrdersContext, actor: Actor | undefined, orderId: string): Promise<readonly HistoryEntry[]> {
  return asActor(ctx, actor, 'read_orders', async (tx) => {
    const id = knownOrderId(orderId);
    if ((await tx.order(id)) === undefined) throw new AppError('not_found', 'orders.not_found');
    return tx.history(id);
  });
}

export function collectionList(ctx: OrdersContext, actor: Actor | undefined): Promise<CollectionList> {
  return asActor(ctx, actor, 'read_orders', (tx) => tx.collectionList());
}

const NOT_AN_INVOICE = { ar: 'ليست فاتورة ضريبية', en: 'Not a tax invoice' } as const;

export function orderSheet(ctx: OrdersContext, actor: Actor | undefined, orderId: string): Promise<OrderSheet> {
  return readOrder(ctx, actor, orderId, (order): OrderSheet => ({ order, notAnInvoice: NOT_AN_INVOICE }));
}

const STATUS_WORDS: Readonly<Record<Language, Readonly<Record<OrderStatus | FulfilmentStatus, string>>>> = {
  ar: {
    pending_confirmation: 'بانتظار التأكيد',
    confirmed: 'مؤكد',
    completed: 'مكتمل',
    rejected: 'مرفوض',
    expired: 'منتهي',
    cancelled: 'ملغى',
    returned: 'مرتجع',
    unfulfilled: 'قيد المعالجة',
    preparing: 'قيد التجهيز',
    out_for_delivery: 'خرج للتوصيل',
    delivered: 'تم التسليم',
    delivery_failed: 'تعذّر التسليم',
    returned_to_merchant: 'رجع إلى المتجر',
  },
  en: {
    pending_confirmation: 'waiting for confirmation',
    confirmed: 'confirmed',
    completed: 'completed',
    rejected: 'rejected',
    expired: 'expired',
    cancelled: 'cancelled',
    returned: 'returned',
    unfulfilled: 'being processed',
    preparing: 'being prepared',
    out_for_delivery: 'out for delivery',
    delivered: 'delivered',
    delivery_failed: 'delivery failed',
    returned_to_merchant: 'back with the store',
  },
};

/** The message the link carries, in the shopper's language. */
export function whatsappMessage(order: OrderView, kind: 'confirm' | 'update'): string {
  const total = isCurrencyCode(order.currency) ? formatMoney(money(BigInt(order.totalMinor), order.currency)) : order.totalMinor;
  const name = order.customer.name;
  const status = STATUS_WORDS[order.language];
  const state = order.status === 'confirmed' ? status[order.fulfilmentStatus] : status[order.status];
  if (order.language === 'ar') {
    return kind === 'confirm'
      ? `مرحبًا ${name}، تم تأكيد طلبك رقم ${order.number} بإجمالي ${total} ${order.currency}. شكرًا لتسوقك معنا.`
      : `مرحبًا ${name}، تحديث على طلبك رقم ${order.number}: ${state}.`;
  }
  return kind === 'confirm'
    ? `Hello ${name}, your order #${order.number} is confirmed. Total: ${total} ${order.currency}. Thank you for shopping with us.`
    : `Hello ${name}, an update on your order #${order.number}: ${state}.`;
}

/** The ready-made wa.me link of an order (spec 10.5): a plain link that opens the merchant's own WhatsApp, not an integration. */
export function whatsappLink(ctx: OrdersContext, actor: Actor | undefined, orderId: string, kind: 'confirm' | 'update'): Promise<WhatsappLink> {
  return readOrder(ctx, actor, orderId, (order): WhatsappLink => {
    const message = whatsappMessage(order, kind);
    return { url: `https://wa.me/${order.customer.phone.replace('+', '')}?text=${encodeURIComponent(message)}`, message };
  });
}
