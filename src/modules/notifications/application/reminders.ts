// The timed part of spec 14: the merchant is reminded about an order waiting for confirmation after 1
// hour and after 12 hours, and told in the panel about a confirmed order that has not moved for 7 days.
// Nothing sleeps: a run looks at the clock and at the orders, and the unique key of each notification
// makes a run that repeats itself harmless. A reminder is written only for an order that still waits,
// and the sender drops one whose order was answered while it queued.
import type { NotificationsContext } from './context.ts';
import { totalText } from './consumer.ts';
import type { OrderFacts } from '../domain/types.ts';

const HOUR_MS = 60 * 60 * 1000;
export const OVERDUE_AFTER_MS = 7 * 24 * HOUR_MS;
const REMINDERS = [
  { kind: 'reminder_12h', after: 12 * HOUR_MS },
  { kind: 'reminder_1h', after: HOUR_MS },
] as const;

export interface ReminderSummary {
  readonly reminders: number;
  readonly overdue: number;
}

async function remindStore(ctx: NotificationsContext, storeId: string, now: Date): Promise<ReminderSummary> {
  return ctx.db.withStore(storeId, async (tx) => {
    const merchant = await ctx.sources.merchant(tx);
    if (merchant === undefined) return { reminders: 0, overdue: 0 };
    let reminders = 0;
    let overdue = 0;
    for (const order of await ctx.sources.pendingOrders(tx)) {
      const age = now.getTime() - order.createdAt.getTime();
      // Only the latest reminder that is due: a worker that was down for a day does not send the 1 hour one late.
      const due = REMINDERS.find((r) => age >= r.after);
      if (due === undefined) continue;
      const written = await ctx.repository.addMail(tx, {
        id: ctx.newId(),
        idempotencyKey: `${due.kind}:${order.id}`,
        kind: due.kind,
        recipient: 'merchant',
        entityType: 'order',
        entityId: order.id,
        locale: merchant.locale,
        to: merchant.email,
        params: { number: order.number, total: totalText(order), storeName: merchant.storeName },
        at: now,
      });
      if (written) reminders += 1;
    }
    const stale: readonly OrderFacts[] = await ctx.sources.staleConfirmed(tx, new Date(now.getTime() - OVERDUE_AFTER_MS));
    for (const order of stale) {
      const written = await ctx.repository.addPanel(tx, {
        id: ctx.newId(),
        idempotencyKey: `overdue_order:${order.id}`,
        kind: 'overdue_order',
        entityType: 'order',
        entityId: order.id,
        params: { number: order.number },
        at: now,
      });
      if (written) overdue += 1;
    }
    return { reminders, overdue };
  });
}

/** Looks at every active store once. One store failing does not hold the others back. */
export async function remind(ctx: NotificationsContext): Promise<ReminderSummary> {
  const now = ctx.clock.now();
  let reminders = 0;
  let overdue = 0;
  for (const storeId of await ctx.repository.activeStores()) {
    try {
      const part = await remindStore(ctx, storeId, now);
      reminders += part.reminders;
      overdue += part.overdue;
    } catch {
      ctx.log('notifications.reminder_store_failed', { store: storeId });
    }
  }
  return { reminders, overdue };
}
