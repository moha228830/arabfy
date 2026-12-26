// The payments module (spec 18.3) put together: its hold store on the orders module's transaction, the providers this
// deployment has, the notification route, the words of its refusals and the job that ends the holds whose time is up.
// A production start has the built-in providers and no more, so the card method has no provider and is never offered
// (PAY-8); a test hands a gateway of its own in `providers`. m20 installs a real gateway here.
import type { Clock } from '../kernel/clock.ts';
import type { Database, Tx } from '../kernel/db/index.ts';
import type { Dictionary, Language } from '../kernel/http/messages.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import type { CheckoutHold } from '../modules/checkout/index.ts';
import { translate } from '../modules/orders/infra/errors.ts';
import { ordersTransactionOn } from '../modules/orders/infra/postgres-orders.ts';
import { createPaymentsService, type InboundHandoff, type PaymentProvider, type PaymentsService, type StoreProviders } from '../modules/payments/index.ts';
import { PAYMENTS_MESSAGES } from '../modules/payments/http/messages.ts';
import { paymentsRoutes } from '../modules/payments/http/notify-routes.ts';
import { BUILTIN_PROVIDERS } from '../modules/payments/infra/builtin-providers.ts';
import { createPostgresPayments } from '../modules/payments/infra/postgres-payments.ts';

export interface PaymentsComposition {
  readonly payments: PaymentsService;
  readonly plugins: readonly RoutePlugin[];
  readonly messages: Readonly<Record<Language, Dictionary>>;
}

export interface PaymentsInput {
  readonly db: Database;
  readonly checkoutHold: CheckoutHold<Tx>;
  readonly clock: Clock;
  /** Gateways beyond the built-in ones. Production passes none until m20. */
  readonly gateways?: readonly PaymentProvider[] | undefined;
  /** The gateways stores installed as apps (spec 18.4), and where the legacy notification path hands them over. */
  readonly storeProviders?: StoreProviders | undefined;
  readonly inbound?: InboundHandoff | undefined;
  readonly holdMinutes?: number | undefined;
}

export function composePayments(input: PaymentsInput): PaymentsComposition {
  const repository = createPostgresPayments(input.db, {
    on: (tx, storeId, context) => ordersTransactionOn(tx, storeId, context, input.checkoutHold, input.clock),
    translate,
  });
  const payments = createPaymentsService({
    repository,
    providers: [...BUILTIN_PROVIDERS, ...(input.gateways ?? [])],
    storeProviders: input.storeProviders,
    inbound: input.inbound,
    clock: input.clock,
    ...(input.holdMinutes === undefined ? {} : { holdMinutes: input.holdMinutes }),
  });
  return { payments, plugins: [paymentsRoutes({ payments })], messages: PAYMENTS_MESSAGES };
}
