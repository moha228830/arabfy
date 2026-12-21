// The route plugins of milestone 9 (staff invitations, the upgrade request, the bulk product work) with test
// doubles for their use cases, for the generated route tests. What the routes do with the real use cases is asked
// over HTTP in test/staff/, test/catalog/ and test/plans/.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { staffRoutes } from '../../src/modules/stores/http/staff-routes.ts';
import type { StaffApi } from '../../src/modules/stores/http/staff-routes.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';

const STAFF_DOUBLE: StaffApi = {
  team: () => Promise.resolve({ members: [], invites: [], used: 0, limit: null }),
  invite: () => Promise.resolve({ id: ID, email: 'double@example.com', groups: [], createdAt: WHEN, expiresAt: WHEN, link: 'https://panel.test/#/invite/double', mailed: true }),
  revokeInvite: () => Promise.resolve(),
  preview: () => Promise.resolve({ storeName: 'double', email: 'double@example.com', groups: [], expiresAt: WHEN }),
  accept: () => Promise.resolve({ storeId: ID, groups: [] }),
};

export const M9_ROUTE_PLUGINS: readonly RoutePlugin[] = [staffRoutes({ staff: STAFF_DOUBLE })];
