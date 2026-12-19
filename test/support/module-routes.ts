// The route plugins of the real modules, as the generated tests see them (TEN-4,
// TEN-5, SEC-3, PLT-1, PLT-3, IDN-2). When a module gains routes, add its plugin
// here with test doubles for its use cases: every generated test then covers the
// new routes without being touched. A route that exists in the application and
// not in this list is a route no generated test asks. The doubles answer a fixed
// value and never touch a database: what the routes do with the real use cases is
// asked over HTTP in test/platform/panel-*.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { identityRoutes, type AccountApi } from '../../src/modules/identity/http/account-routes.ts';
import { storeRoutes, type StoreApi } from '../../src/modules/stores/http/store-routes.ts';
import { COMPAT_ROUTE_PLUGINS } from './compat-routes.ts';
import type { Member, StoreSummary } from '../../src/modules/stores/domain/store.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';

const SUMMARY: StoreSummary = {
  id: ID,
  name: 'double',
  subdomain: 'double-shop',
  status: 'active',
  starred: false,
  currency: 'SAR',
  locale: 'ar',
  role: 'owner',
  createdAt: WHEN,
};
const MEMBER: Member = { accountId: ID, role: 'staff', groups: [], createdAt: WHEN };

const IDENTITY_DOUBLE: AccountApi = {
  me: () => Promise.resolve({ accountId: ID, email: 'double@example.com', emailConfirmed: false, isPlatformAdmin: false, createdAt: WHEN }),
  logout: () => Promise.resolve(),
  changePassword: () => Promise.resolve(),
  regenerateRecoveryCodes: () => Promise.resolve({ recoveryCodes: [] }),
  emailConfirmationStatus: () => Promise.resolve({ email: 'double@example.com', confirmed: false, pending: false }),
  requestEmailConfirmation: () => Promise.resolve(),
  confirmEmail: () => Promise.resolve(),
};

const STORES_DOUBLE: StoreApi = {
  listMyStores: () => Promise.resolve([SUMMARY]),
  createStore: () => Promise.resolve(SUMMARY),
  renameStore: () => Promise.resolve(SUMMARY),
  starStore: () => Promise.resolve(SUMMARY),
  changeSubdomain: () => Promise.resolve(SUMMARY),
  closeStore: () => Promise.resolve(SUMMARY),
  reopenStore: () => Promise.resolve(SUMMARY),
  listMembers: () => Promise.resolve([MEMBER]),
  inviteStaff: () => Promise.resolve(MEMBER),
  changeGroups: () => Promise.resolve(MEMBER),
  removeMember: () => Promise.resolve(),
};

export const MODULE_ROUTE_PLUGINS: readonly RoutePlugin[] = [identityRoutes({ identity: IDENTITY_DOUBLE }), storeRoutes({ stores: STORES_DOUBLE }), ...COMPAT_ROUTE_PLUGINS];
