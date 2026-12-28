// The overview module's route plugin with test doubles for its use cases, for the generated route tests (TEN-4, TEN-5, SEC-3, PLT-1,
// PLT-3). The doubles answer a fixed value and never touch a database: what the routes do with the real use cases is asked
// over HTTP in test/overview/overview.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { overviewRoutes } from '../../src/modules/overview/http/overview-routes.ts';
import type { OverviewService } from '../../src/modules/overview/application/service.ts';
import type { Overview } from '../../src/modules/overview/domain/overview.ts';

const NONE = { minor: '0', orders: 0 } as const;

const VIEW: Overview = {
  currency: 'SAR',
  timeZone: 'Asia/Riyadh',
  lateAfterHours: 12,
  awaiting: { count: 0, late: 0 },
  orders: { today: NONE, week: NONE },
  sales: { today: NONE, week: NONE },
  setup: { product: false, zone: false, payment: false, published: false },
  lowStock: { count: 0, items: [] },
};

const OVERVIEW_DOUBLE: OverviewService = { read: () => Promise.resolve(VIEW) };

export const OVERVIEW_ROUTE_PLUGINS: readonly RoutePlugin[] = [overviewRoutes({ overview: OVERVIEW_DOUBLE })];
