// The apps module's route plugin with a test double for its use cases, for the generated route tests. The merchant's routes are
// store routes (the permission table and the isolation tests ask them all); the notification entry is public with a store id in its
// path, so TEN-5 asks for the test that asks it from another store: test/apps/routes.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { appsRoutes, type AppsApi } from '../../src/modules/apps/http/routes.ts';

const VIEW = { id: 'double', kind: 'payment', name: { ar: 'تجريبي', en: 'double' }, description: { ar: 'تجريبي', en: 'double' }, countries: [], currencies: [], state: 'not_installed', installable: false, fields: [], notifyUrl: '', events: [] } as const;

export const APPS_DOUBLE: AppsApi['apps'] = {
  list: () => Promise.resolve({ apps: [] }),
  get: () => Promise.resolve(VIEW),
  install: () => Promise.resolve(VIEW),
  configure: () => Promise.resolve(VIEW),
  enable: () => Promise.resolve(VIEW),
  pause: () => Promise.resolve(VIEW),
  resume: () => Promise.resolve(VIEW),
  remove: () => Promise.resolve(VIEW),
  receive: () => Promise.resolve(),
  challenge: () => Promise.resolve('double'),
};

export const APPS_ROUTE_PLUGINS: readonly RoutePlugin[] = [appsRoutes({ apps: APPS_DOUBLE })];

export const APPS_EXPLICIT_COVERAGE: Readonly<Record<string, string>> = {
  'POST /v1/apps/:storeId/:appId/notify': 'test/apps/routes.test.ts',
  'GET /v1/apps/:storeId/:appId/notify': 'test/apps/routes.test.ts',
};
