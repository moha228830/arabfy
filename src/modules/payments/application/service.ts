// The payments service: its use cases on one context. main.ts builds it with Postgres and the providers it has.
import { contextOf, type PaymentsDeps } from './context.ts';
import { forwardDueRefunds } from './forwards.ts';
import { applyEvent, receiveNotification, type NotificationInput } from './notifications.ts';
import type { PaymentMethod } from '../../orders/index.ts';
import type { PaymentEvent } from '../domain/provider.ts';
import { PAYMENT_ACTOR } from './settle.ts';
import { startPayment, type StartPaymentInput } from './start.ts';
import { expireDueHolds, expireHold } from './sweep.ts';

export function createPaymentsService(deps: PaymentsDeps) {
  const ctx = contextOf(deps);
  return {
    /** For checkout: takes the stock and the coupon and asks the provider to start; the order is made when the money arrives (spec 18.3). */
    startPayment: (input: StartPaymentInput) => startPayment(ctx, input),
    /** For the provider's server: a payment notification, raw, as it arrived. */
    receiveNotification: (input: NotificationInput) => receiveNotification(ctx, input),
    /** For the apps' worker (spec 18.4): an event the inbound entry already checked and recorded. */
    applyEvent: (storeId: string, method: string, event: PaymentEvent) => applyEvent(ctx, storeId, method, event),
    /** Whether the store has a payment of this method still open: a hold waiting for money, or a refund the gateway has not received. */
    hasOpenWork: (storeId: string, method: PaymentMethod) => ctx.repository.inStore(storeId, { who: PAYMENT_ACTOR, at: ctx.clock.now() }, (tx) => tx.hasOpenWork(method)),
    /** For the worker: sends the refunds of card orders to their gateway. */
    forwardDue: (limit?: number) => forwardDueRefunds(ctx, limit),
    /** For the worker. */
    expireDue: (limit?: number) => expireDueHolds(ctx, limit),
    expireHold: (storeId: string, orderId: string) => expireHold(ctx, storeId, orderId),
  };
}

export type PaymentsService = ReturnType<typeof createPaymentsService>;
