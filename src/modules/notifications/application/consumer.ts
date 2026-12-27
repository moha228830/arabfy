// The consumer of the outbox (spec 14, 15): it turns the events of other modules into mail rows and
// panel notices, inside the transaction that delivers the event. It never sends: a mail service that is
// down must not fail the event (the worker sends, later, and retries). It is an `every` consumer: a
// new order is a new order even when a later event of the same entity was handled first.
//
// The event carries ids only (EVT-2); the order's number, total and the shopper's address are read now,
// through `Sources`. Every notification has a key made from the event, so a second delivery writes
// nothing: the database refuses the key, and this code just asks it.
import { formatMoney, money } from '../../../kernel/money/money.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import type { ConsumerContext, EventConsumer } from '../../../kernel/events/index.ts';
import type { MailKind, MailParams, MailRecipient, Locale, OrderFacts, PanelKind, PanelParams } from '../domain/types.ts';
import type { NotificationsContext } from './context.ts';

export const CONSUMER_NAME = 'notifications';
export const HANDLED_TYPES = ['order.created', 'order.confirmed', 'order.status_changed', 'inventory.low', 'studio.job_finished', 'plan.allowance_reached', 'webhook.endpoint_disabled'] as const;

export function totalText(order: OrderFacts): string {
  const minor = BigInt(order.totalMinor);
  return isCurrencyCode(order.currency) ? `${formatMoney(money(minor, order.currency))} ${order.currency}` : `${order.totalMinor} ${order.currency}`;
}

async function mail(
  ctx: NotificationsContext,
  { tx, event }: ConsumerContext,
  input: { readonly kind: MailKind; readonly recipient: MailRecipient; readonly key: string; readonly to: string; readonly locale: Locale; readonly params: MailParams },
): Promise<void> {
  await ctx.repository.addMail(tx, {
    id: ctx.newId(),
    idempotencyKey: input.key,
    kind: input.kind,
    recipient: input.recipient,
    entityType: event.entityType,
    entityId: event.entityId,
    locale: input.locale,
    to: input.to,
    params: input.params,
    at: ctx.clock.now(),
  });
}

async function panel(ctx: NotificationsContext, { tx, event }: ConsumerContext, kind: PanelKind, params: PanelParams): Promise<void> {
  await ctx.repository.addPanel(tx, {
    id: ctx.newId(),
    idempotencyKey: `${kind}:${event.entityId}:v${event.entityVersion}`,
    kind,
    entityType: event.entityType,
    entityId: event.entityId,
    params,
    at: ctx.clock.now(),
  });
}

function numberOf(payload: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = payload[key];
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

function tokenOf(payload: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' ? value : undefined;
}

async function onOrderCreated(ctx: NotificationsContext, call: ConsumerContext): Promise<void> {
  const order = await ctx.sources.order(call.tx, call.event.entityId);
  if (order === undefined) return;
  await panel(ctx, call, 'new_order', { number: order.number });
  const merchant = await ctx.sources.merchant(call.tx);
  if (merchant === undefined) return;
  await mail(ctx, call, {
    kind: 'new_order',
    recipient: 'merchant',
    key: `new_order:${call.event.entityId}`,
    to: merchant.email,
    locale: merchant.locale,
    params: { number: order.number, total: totalText(order), storeName: merchant.storeName },
  });
}

// A shopper is mailed only when the shopper gave an address (spec 14).
async function onOrderMoved(ctx: NotificationsContext, call: ConsumerContext, kind: 'order_confirmed' | 'order_updated'): Promise<void> {
  const order = await ctx.sources.order(call.tx, call.event.entityId);
  if (order === undefined || order.email === '') return;
  const merchant = await ctx.sources.merchant(call.tx);
  await mail(ctx, call, {
    kind,
    recipient: 'shopper',
    key: kind === 'order_confirmed' ? `order_confirmed:${call.event.entityId}` : `order_updated:${call.event.entityId}:v${call.event.entityVersion}`,
    to: order.email,
    locale: order.language,
    params: { number: order.number, total: totalText(order), status: order.status, ...(merchant === undefined ? {} : { storeName: merchant.storeName }) },
  });
}

// The store used 80% or 100% of its monthly orders: the merchant is told once per threshold (the entity is the
// cycle's allowance record, its version 1 for 80% and 2 for 100%, so the key is the event's own).
async function onAllowanceReached(ctx: NotificationsContext, call: ConsumerContext): Promise<void> {
  const threshold = numberOf(call.event.payload, 'threshold');
  const used = numberOf(call.event.payload, 'used');
  const allowance = numberOf(call.event.payload, 'allowance');
  if (threshold === undefined || used === undefined || allowance === undefined) return;
  const counts = { threshold, used, allowance };
  await panel(ctx, call, 'plan_allowance', counts);
  const merchant = await ctx.sources.merchant(call.tx);
  if (merchant === undefined) return;
  await mail(ctx, call, {
    kind: 'plan_allowance',
    recipient: 'merchant',
    key: `plan_allowance:${call.event.entityId}:v${call.event.entityVersion}`,
    to: merchant.email,
    locale: merchant.locale,
    params: { ...counts, storeName: merchant.storeName },
  });
}

// A webhook endpoint was switched off after repeated failures (spec 18.12): the owner is told. The entity version counts
// the times it was switched off, so each time is told once.
async function onWebhookDisabled(ctx: NotificationsContext, call: ConsumerContext): Promise<void> {
  const failures = numberOf(call.event.payload, 'failures');
  if (failures === undefined) return;
  await panel(ctx, call, 'webhook_disabled', { failures });
  const merchant = await ctx.sources.merchant(call.tx);
  if (merchant === undefined) return;
  await mail(ctx, call, {
    kind: 'webhook_disabled',
    recipient: 'merchant',
    key: `webhook_disabled:${call.event.entityId}:v${call.event.entityVersion}`,
    to: merchant.email,
    locale: merchant.locale,
    params: { failures, storeName: merchant.storeName },
  });
}

export function createNotificationConsumer(ctx: NotificationsContext): EventConsumer {
  return {
    name: CONSUMER_NAME,
    types: HANDLED_TYPES,
    delivery: 'every',
    async handle(call) {
      const { event } = call;
      switch (event.type) {
        case 'order.created':
          return onOrderCreated(ctx, call);
        case 'webhook.endpoint_disabled':
          return onWebhookDisabled(ctx, call);
        case 'order.confirmed':
          return onOrderMoved(ctx, call, 'order_confirmed');
        case 'order.status_changed':
          // A confirmation announces itself twice (status changed and confirmed); the shopper reads it once.
          if (event.payload.action === 'confirm' && event.payload.status === 'confirmed') return undefined;
          return onOrderMoved(ctx, call, 'order_updated');
        case 'inventory.low': {
          const available = numberOf(event.payload, 'available');
          const threshold = numberOf(event.payload, 'threshold');
          return panel(ctx, call, 'low_stock', { ...(available === undefined ? {} : { available }), ...(threshold === undefined ? {} : { threshold }) });
        }
        case 'studio.job_finished': {
          const outcome = tokenOf(event.payload, 'outcome');
          const jobKind = tokenOf(event.payload, 'kind');
          return panel(ctx, call, 'build_result', { ...(outcome === undefined ? {} : { outcome }), ...(jobKind === undefined ? {} : { jobKind }) });
        }
        case 'plan.allowance_reached':
          return onAllowanceReached(ctx, call);
        default:
          return undefined;
      }
    },
  };
}
