// The policies and metrics route plugins with test doubles for their use cases, for the
// generated route tests (TEN-4, SEC-3, PLT-1, PLT-3). Add POLICIES_ROUTE_PLUGINS to the
// list in test/support/module-routes.ts. The doubles answer a fixed value and never touch
// a database: what the routes do with the real use cases is asked in test/content/ and test/metrics/.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { metricsRoutes } from '../../src/modules/metrics/http/metrics-routes.ts';
import type { ProductMetrics } from '../../src/modules/metrics/index.ts';
import { policyRoutes, type StorePoliciesApi } from '../../src/modules/policies/http/policy-routes.ts';
import type { StorePolicyView } from '../../src/modules/policies/index.ts';

const POLICY: StorePolicyView = { kind: 'return', bodyAr: '', bodyEn: 'double', customised: false, updatedAt: null };

const POLICIES_DOUBLE: StorePoliciesApi = {
  list: () => Promise.resolve([POLICY]),
  get: () => Promise.resolve(POLICY),
  update: () => Promise.resolve(POLICY),
};

const METRICS: ProductMetrics = {
  asOf: new Date('2030-01-01T00:00:00.000Z'),
  funnel: { signedUp: 0, storeCreated: 0, storePublished: 0, firstProduct: 0, firstOrder: 0 },
  storesCreated: 0,
  storesPublished: 0,
  minutesToPublishedWithProducts: null,
  minutesToFirstOrder: null,
  ordersWithin14Days: { eligible: 0, received: 0, share: null },
  confirmation: { medianMinutes: null, expiredShare: null },
  orders: { total: 0, storesWithOrders: 0, perStore: null },
  cartToOrder: { carts: 0, orders: 0, share: null },
  builds: { succeeded: 0, failed: 0, successShare: null },
  aiCost: { totalMicros: 0, stores: 0, perStoreMicros: null },
  features: { aiEdits: 0, storesWithAiEdits: 0, rollbacks: 0, storesWithRollbacks: 0 },
  retention4Weeks: { eligible: 0, retained: 0, share: null },
};

export const POLICIES_ROUTE_PLUGINS: readonly RoutePlugin[] = [
  policyRoutes({ policies: POLICIES_DOUBLE }),
  metricsRoutes({ metrics: { read: () => Promise.resolve(METRICS) } }),
];
