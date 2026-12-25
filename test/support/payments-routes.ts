// The payments module's route plugin with a test double for its use case, for the generated route tests. The one route
// is public (a provider's signature is its credential) and has a store id in its path, so TEN-5 asks for the test that
// asks it from another store: test/payments/notify-route.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { paymentsRoutes } from '../../src/modules/payments/http/notify-routes.ts';

export const PAYMENTS_ROUTE_PLUGINS: readonly RoutePlugin[] = [paymentsRoutes({ payments: { receiveNotification: () => Promise.resolve() } })];

export const PAYMENTS_EXPLICIT_COVERAGE: Readonly<Record<string, string>> = {
  'POST /v1/payments/:storeId/:method/notify': 'test/payments/notify-route.test.ts',
};
