// The payments service: its use cases on one context. main.ts builds it with Postgres and the providers it has.
import { contextOf, type PaymentsDeps } from './context.ts';
import { receiveNotification, type NotificationInput } from './notifications.ts';
import { startPayment, type StartPaymentInput } from './start.ts';
import { expireDueHolds, expireHold } from './sweep.ts';

export function createPaymentsService(deps: PaymentsDeps) {
  const ctx = contextOf(deps);
  return {
    /** For checkout: takes the stock and the coupon and asks the provider to start; the order is made when the money arrives (spec 18.3). */
    startPayment: (input: StartPaymentInput) => startPayment(ctx, input),
    /** For the provider's server: a payment notification, raw, as it arrived. */
    receiveNotification: (input: NotificationInput) => receiveNotification(ctx, input),
    /** For the worker. */
    expireDue: (limit?: number) => expireDueHolds(ctx, limit),
    expireHold: (storeId: string, orderId: string) => expireHold(ctx, storeId, orderId),
  };
}

export type PaymentsService = ReturnType<typeof createPaymentsService>;
