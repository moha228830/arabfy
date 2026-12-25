// The route plugins of milestone 7 (plans, export, admin) with test doubles for their use cases, for the
// generated route tests (TEN-4, TEN-5, SEC-3, PLT-1, PLT-3, IDN-2). The policies, metrics and legal routes
// are in policies-routes.ts. The doubles answer a fixed value and never touch a database: what the routes do
// with the real use cases is asked over HTTP in test/stores/, test/admin/, test/content/ and test/metrics/.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { legalPages } from '../../src/compose/legal.ts';
import { adminAccessRoutes, type AdminAccessApi } from '../../src/modules/admin/http/access-routes.ts';
import { adminRoutes, type AdminApi } from '../../src/modules/admin/http/admin-routes.ts';
import { adminCompleteRoutes, type AdminCompleteApi } from '../../src/modules/admin/http/complete-routes.ts';
import { adminOpsRoutes, type AdminOpsApi } from '../../src/modules/admin/http/ops-routes.ts';
import type { Health, StoreDetail, StoreRow, UsageSummary } from '../../src/modules/admin/index.ts';
import { exportRoutes } from '../../src/modules/export/http/export-routes.ts';
import { planRoutes, type PlansApi } from '../../src/modules/plans/http/plan-routes.ts';
import type { PlanOverview, PlanView } from '../../src/modules/plans/index.ts';
import type { StoreSummary } from '../../src/modules/stores/domain/store.ts';
import { POLICIES_ROUTE_PLUGINS } from './policies-routes.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';
const URLS: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' };

const PLAN: PlanView = { code: 'starter', nameAr: 'مجانية', nameEn: 'double', limits: { orders: 100, stores: 1, products: 50, staff: 1, aiMonthlyMicroUsd: 0, storageBytes: 1 } };
const OVERVIEW: PlanOverview = {
  plan: PLAN,
  usage: { orders: { used: 0, allowance: 100, overage: 0, cycleStart: WHEN, cycleEnd: WHEN, alerted: [] }, products: 0, staff: 0, stores: 1, storageBytes: 0 },
  ai: { usedMicroUsd: 0, limitMicroUsd: 0, monthStart: WHEN, monthEnd: WHEN },
  upgradeRequestedAt: null,
};
const PLANS_DOUBLE: PlansApi = {
  planOf: () => Promise.resolve(OVERVIEW),
  listPlans: () => Promise.resolve([PLAN]),
  requestUpgrade: () => Promise.resolve({ requestedAt: WHEN }),
};

const SUMMARY: StoreSummary = { id: ID, name: 'double', subdomain: 'double-shop', status: 'active', starred: false, paused: false, currency: 'SAR', locale: 'ar', role: 'owner', scopes: [], createdAt: WHEN };
const STORE_ROW: StoreRow = { id: ID, name: 'double', subdomain: 'double-shop', status: 'active', ownerEmail: undefined, createdAt: WHEN, statusChangedAt: WHEN };
const STORE_DETAIL: StoreDetail = { ...STORE_ROW, approvedAt: undefined, suspendedAt: undefined, closedAt: undefined, pausedAt: undefined, ownerEmailConfirmed: false, currency: 'SAR', locale: 'ar', members: 1, jobs: 0, suspensionReason: undefined };
const EMPTY = { items: [], total: 0 } as const;
const USAGE: UsageSummary = { todayMicroUsd: '0', dailyLimitMicroUsd: undefined, byStatus: {}, topAccounts: [] };
const HEALTH: Health = {
  database: 'ok',
  outbox: { pending: 0, dead: 0, oldestPendingSeconds: 0 },
  jobs: { queued: 0, running: 0, failedLastDay: 0 },
  buildSuccess: { ratePermille: undefined, sample: 0, firing: false },
  requests: { pending: 0 },
  checkedAt: WHEN,
};

const ADMIN_DOUBLE: AdminApi = {
  signIn: () => Promise.resolve({ status: 'mfa_required' }),
  signOut: () => Promise.resolve(),
  whoAmI: () => Promise.resolve({ accountId: ID }),
  searchStores: () => Promise.resolve({ items: [STORE_ROW], total: 1 }),
  storeDetail: () => Promise.resolve(STORE_DETAIL),
  approveStore: () => Promise.resolve(SUMMARY),
  suspendStore: () => Promise.resolve(SUMMARY),
  reinstateStore: () => Promise.resolve(SUMMARY),
  enterStore: () => Promise.resolve({ id: ID, storeId: ID, token: 'imp_double', startedAt: WHEN, expiresAt: WHEN }),
  leaveStore: () => Promise.resolve(),
};

const ADMIN_OPS_DOUBLE: AdminOpsApi = {
  allowedEmails: () => Promise.resolve([]),
  allowEmail: () => Promise.resolve(),
  disallowEmail: () => Promise.resolve(),
  signupMode: () => Promise.resolve('list'),
  setSignupMode: () => Promise.resolve(),
  serviceRequests: () => Promise.resolve(EMPTY),
  markRequest: () => Promise.resolve(),
  buildJobs: () => Promise.resolve(EMPTY),
  usage: () => Promise.resolve(USAGE),
  setDailyCap: () => Promise.resolve(),
  auditLog: () => Promise.resolve(EMPTY),
  health: () => Promise.resolve(HEALTH),
};

const ADMIN_COMPLETE_DOUBLE: AdminCompleteApi = {
  storePlan: () => Promise.resolve({ current: PLAN, plans: [PLAN], usage: OVERVIEW.usage, over: [] }),
  changeStorePlan: () => Promise.resolve({ from: 'starter', to: 'growth', over: [] }),
  metrics: () =>
    Promise.resolve({
      stores: { active: 0, pendingReview: 0, suspended: 0, newLast7: 0, newLast30: 0 },
      daily: [],
      totals: [],
      nearAllowance: [],
      buildSuccess: { ratePermille: undefined, sample: 0, firing: false },
      ai: { todayMicroUsd: '0', capMicroUsd: '0', capIsDefault: true },
      generatedAt: WHEN,
    }),
};

const ADMIN_ACCESS_DOUBLE: AdminAccessApi = {
  currentEntry: () => Promise.resolve(undefined),
  leaveEntry: () => Promise.resolve(),
  accessLog: () => Promise.resolve([]),
};

export const M7_ROUTE_PLUGINS: readonly RoutePlugin[] = [
  planRoutes({ plans: PLANS_DOUBLE }),
  exportRoutes({ exports: { exportCsv: () => Promise.resolve({ filename: 'double.csv', body: '' }) } }),
  ...POLICIES_ROUTE_PLUGINS,
  adminRoutes({ admin: ADMIN_DOUBLE, urls: URLS }),
  adminOpsRoutes({ admin: ADMIN_OPS_DOUBLE }),
  adminCompleteRoutes({ admin: ADMIN_COMPLETE_DOUBLE }),
  adminAccessRoutes({ admin: ADMIN_ACCESS_DOUBLE }),
  legalPages(URLS),
];

/**
 * Routes with an id that are not store routes, and the test that asks each of them with an id that is not there
 * or is another merchant's (TEN-5). An admin names any store by its id on purpose: what the route must do is
 * answer an unknown or deleted one like a store that does not exist.
 */
export const M7_EXPLICIT_COVERAGE: Readonly<Record<string, string>> = {
  'GET /v1/admin/stores/:storeId': 'test/admin/routes.test.ts',
  'POST /v1/admin/stores/:storeId/approve': 'test/admin/routes.test.ts',
  'POST /v1/admin/stores/:storeId/suspend': 'test/admin/routes.test.ts',
  'POST /v1/admin/stores/:storeId/reinstate': 'test/admin/routes.test.ts',
  'POST /v1/admin/stores/:storeId/enter': 'test/admin/routes.test.ts',
  'POST /v1/admin/stores/:storeId/leave': 'test/admin/routes.test.ts',
  'GET /v1/admin/stores/:storeId/plan': 'test/admin/complete.routes.test.ts',
  'PUT /v1/admin/stores/:storeId/plan': 'test/admin/complete.routes.test.ts',
  'POST /v1/admin/requests/:requestId/status': 'test/admin/routes.test.ts',
  'GET /v1/account/stores/:storeId/admin-access': 'test/admin/routes.test.ts',
};
