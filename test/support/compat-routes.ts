// The compatibility routes, as the generated tests see them (TEN-4, TEN-5, SEC-3,
// PLT-1, PLT-3, IDN-2), over stub use cases. The integration adds
// `COMPAT_ROUTE_PLUGINS` to MODULE_ROUTE_PLUGINS in module-routes.ts and
// `COMPAT_EXPLICIT_COVERAGE` to EXPLICIT_COVERAGE in route-coverage.ts.
import { createFixedClock } from '../../src/kernel/clock.ts';
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { compatRoutes, STREAM_TIMINGS } from '../../src/modules/compat/http/routes.ts';
import { createFakes, NOW, URLS } from '../compat/fakes.ts';
import { createStartFakes } from '../compat/start-fakes.ts';

const fakes = createFakes();

export const COMPAT_ROUTE_PLUGINS: readonly RoutePlugin[] = [
  compatRoutes(
    { identity: fakes.identity, stores: fakes.stores, clock: createFixedClock(NOW), urls: URLS },
    STREAM_TIMINGS,
    createStartFakes({ authenticate: () => Promise.resolve(undefined) }, []).deps,
  ),
];

/**
 * The routes with an id that are not store routes (the account is the principal and the adapter finds the store),
 * and the test that asks each of them from another account (TEN-5).
 */
export const COMPAT_EXPLICIT_COVERAGE: Readonly<Record<string, string>> = {
  // A theme id names a ready theme the platform ships, not a store's row: nothing of another account's can be reached through it.
  'GET /api/sanono/:id': 'test/compat/sanono.test.ts',
  'POST /api/sanono/:id/start': 'test/compat/sanono.test.ts',
  'POST /api/projects/:id/open': 'test/compat/projects.test.ts',
  'POST /api/projects/:id/rename': 'test/compat/projects.test.ts',
  'POST /api/projects/:id/star': 'test/compat/projects.test.ts',
  'DELETE /api/projects/:id/delete': 'test/compat/projects.test.ts',
  'POST /api/projects/:id/prompt': 'test/compat/studio.test.ts',
  'POST /api/projects/:id/attachments': 'test/compat/studio.test.ts',
  'GET /api/projects/:id/attachments': 'test/compat/studio.test.ts',
  'DELETE /api/projects/:id/attachments': 'test/compat/studio.test.ts',
  'POST /api/projects/:id/stop': 'test/compat/studio.test.ts',
  'GET /api/projects/:id/state': 'test/compat/studio.test.ts',
  'GET /api/projects/:id/versions': 'test/compat/studio.test.ts',
  'POST /api/projects/:id/revert': 'test/compat/studio.test.ts',
  'POST /api/projects/:id/publish': 'test/compat/studio.test.ts',
  'PUT /api/projects/:id/tier': 'test/compat/studio.test.ts',
  'GET /api/projects/:id/events': 'test/compat/studio.test.ts',
  'GET /api/projects/:id/launch': 'test/compat/studio.test.ts',
  'PUT /api/projects/:id/launch': 'test/compat/studio.test.ts',
  'GET /api/projects/:id/slug': 'test/compat/projects.test.ts',
  'POST /api/projects/:id/slug': 'test/compat/projects.test.ts',
};
