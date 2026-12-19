// The compatibility routes, as the generated tests see them (TEN-4, TEN-5, SEC-3,
// PLT-1, PLT-3, IDN-2), over stub use cases. The integration adds
// `COMPAT_ROUTE_PLUGINS` to MODULE_ROUTE_PLUGINS in module-routes.ts and
// `COMPAT_EXPLICIT_COVERAGE` to EXPLICIT_COVERAGE in route-coverage.ts.
import { createFixedClock } from '../../src/kernel/clock.ts';
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { compatRoutes } from '../../src/modules/compat/http/routes.ts';
import { createFakes, NOW, URLS } from '../compat/fakes.ts';

const fakes = createFakes();

export const COMPAT_ROUTE_PLUGINS: readonly RoutePlugin[] = [
  compatRoutes({ identity: fakes.identity, stores: fakes.stores, clock: createFixedClock(NOW), urls: URLS }),
];

/**
 * The routes with an id that are not store routes (the account is the principal and the adapter finds the store),
 * and the test that asks each of them from another account (TEN-5).
 */
export const COMPAT_EXPLICIT_COVERAGE: Readonly<Record<string, string>> = {
  'POST /api/projects/:id/open': 'test/compat/projects.test.ts',
  'POST /api/projects/:id/rename': 'test/compat/projects.test.ts',
  'POST /api/projects/:id/star': 'test/compat/projects.test.ts',
  'DELETE /api/projects/:id/delete': 'test/compat/projects.test.ts',
  'GET /api/projects/:id/slug': 'test/compat/projects.test.ts',
  'POST /api/projects/:id/slug': 'test/compat/projects.test.ts',
};
