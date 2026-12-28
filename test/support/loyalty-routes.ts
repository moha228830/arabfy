// The loyalty module's merchant route plugin with test doubles for its use cases, for the generated route tests (TEN-4, TEN-5, SEC-3, PLT-1,
// PLT-3). The doubles answer a fixed value and never touch a database: what the routes do with the real use cases is asked
// over HTTP in test/loyalty/loyalty.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { loyaltyRoutes } from '../../src/modules/loyalty/http/routes.ts';
import type { LoyaltyService } from '../../src/modules/loyalty/application/service.ts';
import { DEFAULT_SETTINGS, type CustomerPoints } from '../../src/modules/loyalty/domain/types.ts';

const ID = '99999999-9999-4999-8999-999999999999';

const POINTS: CustomerPoints = { customerId: ID, available: '0', pending: '0', entries: [] };

const LOYALTY_DOUBLE: LoyaltyService = {
  settings: () => Promise.resolve(DEFAULT_SETTINGS),
  saveSettings: () => Promise.resolve(DEFAULT_SETTINGS),
  customer: () => Promise.resolve(POINTS),
  adjust: () => Promise.resolve(POINTS),
  top: () => Promise.resolve([]),
  earnedFor: () => Promise.resolve(0),
  reconcile: () => Promise.resolve(),
  runDue: () => Promise.resolve({ reconciled: 0, expired: 0 }),
};

export const LOYALTY_ROUTE_PLUGINS: readonly RoutePlugin[] = [loyaltyRoutes({ loyalty: LOYALTY_DOUBLE })];
