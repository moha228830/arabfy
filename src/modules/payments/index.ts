// The payments module's public surface (spec 18.3): the provider contract, the hold that waits for money, and the use
// cases that start a payment, hear the provider's notification and end the holds whose time is up. Postgres and the
// providers are in infra/ and are built in the composition root.
export { createPaymentsService } from './application/service.ts';
export type { PaymentsService } from './application/service.ts';
export type { PaymentsDeps, InboundHandoff, ProviderPurpose, ProviderRegistry, StoreProviders } from './application/context.ts';
export { MAX_FORWARD_ATTEMPTS } from './application/forwards.ts';
export { decodeEvent, encodeEvent } from './domain/events.ts';
export type { NotificationInput } from './application/notifications.ts';
export type { PaymentStarted, StartPaymentInput } from './application/start.ts';
export type { PaymentsRepository, PaymentsTransaction } from './application/ports.ts';
export { DEFAULT_HOLD_MINUTES, HOLD_STATUSES } from './domain/holds.ts';
export type { Hold, HoldStatus } from './domain/holds.ts';
export type {
  IncomingNotification,
  PaymentEvent,
  PaymentProvider,
  PaymentRequest,
  PaymentStart,
  PaymentState,
  RefundRequest,
  RefundResult,
} from './domain/provider.ts';
