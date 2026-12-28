// Messages about an order on WhatsApp (spec 18.16). The consumer queues them inside the delivery of the event; the worker
// sends what is due, outside any transaction, and writes down what happened. A failure is retried with a growing wait and
// never touches the order. A store sends at most MESSAGES_PER_HOUR in any hour. Transactional only: a message goes for one
// order, to the phone that order carries.
import { awaitsConfirmation, type FulfilmentStatus } from '../../orders/index.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { EventConsumer } from '../../../kernel/events/index.ts';
import { newId } from '../../../kernel/ids.ts';
import { checkoutOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { Locale } from '../domain/types.ts';
import type { MessageKind, MessageOutcome, MessageStore, OutgoingMessage, QueuedMessage, SenderDirectory, SendResult, StoreRunner } from './whatsapp-ports.ts';

export const MESSAGES_PER_HOUR = 300;
export const MAX_MESSAGE_ATTEMPTS = 8;
const BATCH = 20;
const HOLD_MS = 10 * 60_000;
const HOUR_MS = 60 * 60_000;

export interface WhatsappDeps<Scope> {
  readonly db: StoreRunner<Scope>;
  readonly store: MessageStore<Scope>;
  readonly senders: SenderDirectory;
  readonly urls: UrlConfig;
  readonly clock?: Clock;
  /** Gives the review link of an order when reviews exist (spec 18.15); without it the plain template goes. */
  /** The buyer's review link of a delivered order (spec 18.15), from the reviews module; none sends the plain delivered template. */
  readonly reviewLink?: (scope: Scope, order: { readonly id: string; readonly subdomain: string }) => Promise<string | undefined>;
  readonly outcome?: MessageOutcome<Scope>;
  readonly log?: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

export interface WhatsappChannel<Scope> {
  readonly consumer: EventConsumer;
  /** Queues a confirmation request for an order (the confirmations module asks); `attempt` tells one request from a resend. */
  requestConfirmation(scope: Scope, input: { readonly orderId: string; readonly locale: Locale; readonly attempt: number }): Promise<void>;
  /** Sends what is due, in every store that has something due. */
  sendDue(): Promise<{ readonly sent: number; readonly failed: number; readonly dead: number; readonly skipped: number }>;
}

/** One minute after the first failure, doubling, an hour at most. */
export const messageBackoff = (failures: number): number => Math.min(60_000 * 2 ** (failures - 1), HOUR_MS);

/** Which message a delivery stage sends. */
const SHIPMENT_MESSAGES: Partial<Record<FulfilmentStatus, { readonly key: string; readonly kind: MessageKind }>> = {
  out_for_delivery: { key: 'shipped', kind: 'order_shipped' },
  delivered: { key: 'delivered', kind: 'order_delivered' },
};

type Prepared = { readonly queued: QueuedMessage; readonly message: OutgoingMessage };
type Done = { readonly queued: QueuedMessage; readonly result: SendResult };

export function createWhatsappChannel<Scope>(deps: WhatsappDeps<Scope>): WhatsappChannel<Scope> {
  const clock = deps.clock ?? systemClock;
  const log = deps.log ?? (() => undefined);

  const queue = (scope: Scope, key: string, orderId: string, kind: MessageKind, locale: Locale): Promise<boolean> => deps.store.enqueue(scope, { id: newId(), key, orderId, kind, locale, at: clock.now() });

  const consumer: EventConsumer = {
    name: 'whatsapp-orders',
    types: ['order.created', 'shipment.changed'],
    delivery: 'every',
    async handle({ event }) {
      // The store of the delivery: this joins its transaction.
      await deps.db.withStore(event.storeId, async (scope) => {
        // A store without the app queues nothing: nothing changes for any of its orders.
        if (!(await deps.store.channelOn(scope))) return;
        const orderId = event.type === 'order.created' ? event.entityId : event.payload['orderId'];
        if (typeof orderId !== 'string') return;
        const order = await deps.store.order(scope, orderId);
        if (order === undefined) return;
        if (event.type === 'order.created') await queue(scope, `received:${orderId}`, orderId, 'order_received', order.language);
        else {
          const sent = SHIPMENT_MESSAGES[order.fulfilmentStatus];
          if (sent !== undefined) await queue(scope, `${sent.key}:${orderId}`, orderId, sent.kind, order.language);
        }
      });
    },
  };

  async function prepare(scope: Scope, queued: QueuedMessage): Promise<OutgoingMessage | undefined> {
    const order = await deps.store.order(scope, queued.orderId);
    // An erased order has no number left to send to; a request to confirm is stale once the order moved.
    if (order === undefined || !/^\+[0-9]{8,15}$/u.test(order.phone)) return undefined;
    if (queued.kind === 'cod_confirm' && !awaitsConfirmation(order.status)) return undefined;
    const review = queued.kind === 'order_delivered' ? await deps.reviewLink?.(scope, { id: queued.orderId, subdomain: order.subdomain }) : undefined;
    return {
      to: order.phone,
      kind: queued.kind,
      locale: queued.locale,
      params: {
        storeName: order.storeName,
        number: String(order.number),
        total: order.total,
        trackingUrl: `${checkoutOrigin(deps.urls)}/o/${order.subdomain}/${order.trackingToken}?lang=${queued.locale}`,
        ...(review === undefined ? {} : { reviewUrl: review }),
      },
    };
  }

  async function take(storeId: string, now: Date): Promise<{ readonly prepared: Prepared[]; readonly skipped: number }> {
    return deps.db.withStore(storeId, async (scope) => {
      const room = MESSAGES_PER_HOUR - (await deps.store.sentSince(scope, new Date(now.getTime() - HOUR_MS)));
      const prepared: Prepared[] = [];
      let skipped = 0;
      if (room <= 0) return { prepared, skipped };
      for (const queued of await deps.store.claimDue(scope, now, Math.min(BATCH, room), new Date(now.getTime() + HOLD_MS))) {
        const message = await prepare(scope, queued);
        if (message === undefined) {
          await deps.store.markSkipped(scope, queued.id);
          await deps.outcome?.(scope, { orderId: queued.orderId, kind: queued.kind, result: 'skipped' });
          skipped += 1;
        } else prepared.push({ queued, message });
      }
      return { prepared, skipped };
    });
  }

  async function record(storeId: string, done: readonly Done[]): Promise<{ sent: number; failed: number; dead: number }> {
    const totals = { sent: 0, failed: 0, dead: 0 };
    await deps.db.withStore(storeId, async (scope) => {
      for (const { queued, result } of done) {
        const now = clock.now();
        if (result.ok) {
          await deps.store.markSent(scope, queued.id, result.messageId, now);
          await deps.outcome?.(scope, { orderId: queued.orderId, kind: queued.kind, result: 'sent' });
          totals.sent += 1;
          continue;
        }
        const attempts = queued.attempts + 1;
        const dead = result.permanent || attempts >= MAX_MESSAGE_ATTEMPTS;
        await deps.store.markFailed(scope, queued.id, { attempts, next: new Date(now.getTime() + messageBackoff(attempts)), dead, code: result.code.slice(0, 60) });
        if (dead) {
          await deps.outcome?.(scope, { orderId: queued.orderId, kind: queued.kind, result: 'dead' });
          totals.dead += 1;
          log('whatsapp.message_dead', { store: storeId, message: queued.id, kind: queued.kind, code: result.code.slice(0, 60) });
        } else totals.failed += 1;
      }
    });
    return totals;
  }

  return {
    consumer,
    async requestConfirmation(scope, input) {
      await queue(scope, `confirm:${input.orderId}:${input.attempt}`, input.orderId, 'cod_confirm', input.locale);
    },
    async sendDue() {
      const total = { sent: 0, failed: 0, dead: 0, skipped: 0 };
      for (const storeId of (await deps.store.storesDue(clock.now())).slice(0, 200)) {
        const sender = await deps.senders.senderFor(storeId);
        // The app is off or paused: what is queued waits, and goes when it is back.
        if (sender === undefined) continue;
        const { prepared, skipped } = await take(storeId, clock.now());
        const done: Done[] = [];
        for (const { queued, message } of prepared) {
          let result: SendResult;
          try {
            result = await sender.send(message);
          } catch (error) {
            result = { ok: false, permanent: false, code: error instanceof Error ? error.name : 'send_error' };
          }
          done.push({ queued, result });
        }
        const recorded = await record(storeId, done);
        total.sent += recorded.sent;
        total.failed += recorded.failed;
        total.dead += recorded.dead;
        total.skipped += skipped;
      }
      return total;
    },
  };
}
