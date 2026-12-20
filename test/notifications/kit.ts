// Shared set-up for the notifications tests: the orders rig (a real database, a fixed clock, a shop
// with stock), the notifications module on Postgres with a mailer that can be switched off, and a
// dispatcher that carries the outbox events to the module's consumer.
import { randomUUID } from 'node:crypto';
import { createDispatcher, type Dispatcher } from '../../src/kernel/events/index.ts';
import type { PlacedOrder } from '../../src/modules/orders/index.ts';
import type { Mailer, OutgoingMail } from '../../src/modules/notifications/index.ts';
import { createPostgresNotifications, type Notifications } from '../../src/modules/notifications/infra/create-notifications.ts';
import { placeInput, freshPhone, makeVariant, createOrdersRig, type OrdersRig } from '../orders/kit.ts';

export { HOUR_MS } from '../orders/kit.ts';

export interface FakeMailer extends Mailer {
  /** While true every send fails, like a mail service that is down. */
  down: boolean;
  readonly sent: OutgoingMail[];
  readonly attempts: { count: number };
}

export function createFakeMailer(): FakeMailer {
  const sent: OutgoingMail[] = [];
  const attempts = { count: 0 };
  const mailer: FakeMailer = {
    down: false,
    sent,
    attempts,
    send(mail) {
      attempts.count += 1;
      if (mailer.down) return Promise.reject(new Error('mail service down'));
      sent.push(mail);
      return Promise.resolve();
    },
  };
  return mailer;
}

export interface NotifyRig {
  readonly orders: OrdersRig;
  readonly notifications: Notifications;
  readonly mailer: FakeMailer;
  readonly dispatcher: Dispatcher;
  /** The address of the shop's owner account (the merchant's mail goes there). */
  readonly ownerEmail: string;
  variant(): Promise<string>;
  /** Places an order; `email` is what the shopper typed at checkout, if anything. */
  place(options?: { email?: string; language?: 'ar' | 'en'; storeId?: string; variantId?: string }): Promise<PlacedOrder>;
  /** Carries the outbox events to the consumer, then sends what is due. */
  pump(): Promise<void>;
}

export async function createNotifyRig(): Promise<NotifyRig> {
  const orders = await createOrdersRig();
  const td = orders.catalog.stores.td;
  const mailer = createFakeMailer();
  const notifications = createPostgresNotifications({ db: td.db, mailer, clock: orders.catalog.stores.clock });
  const dispatcher = createDispatcher({ db: td.db, clock: orders.catalog.stores.clock });
  dispatcher.register(notifications.consumer);
  const owner = await td.admin.query<{ email: string }>(
    `SELECT a.email FROM store_members m JOIN accounts a ON a.id = m.account_id WHERE m.store_id = $1 AND m.role = 'owner'`,
    [orders.shop.storeId],
  );
  const ownerEmail = owner.rows[0]?.email;
  if (ownerEmail === undefined) throw new Error('the shop has no owner account');
  let variantId: string | undefined;
  const rig: NotifyRig = {
    orders,
    notifications,
    mailer,
    dispatcher,
    ownerEmail,
    async variant() {
      variantId ??= await makeVariant(orders, { stock: 10_000 });
      return variantId;
    },
    async place(options = {}) {
      const base = placeInput(orders, { variantId: options.variantId ?? (await rig.variant()), phone: freshPhone(), ...(options.storeId === undefined ? {} : { storeId: options.storeId }) });
      return orders.orders.placeOrder({
        ...base,
        language: options.language ?? 'ar',
        customer: { ...base.customer, ...(options.email === undefined ? {} : { email: options.email }) },
        checkoutSession: randomUUID(),
        idempotencyKey: randomUUID(),
      });
    },
    async pump() {
      await dispatcher.runOnce();
      await notifications.worker.sendDue();
    },
  };
  return rig;
}
