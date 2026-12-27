// The traffic module's merchant route plugin with a test double for its use case, for the generated route tests
// (TEN-4, TEN-5, SEC-3, PLT-1, PLT-3). The double answers a fixed value and never touches a database: what the
// route does with the real use case is asked over HTTP in test/traffic/storefront.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import type { TrafficReports } from '../../src/modules/traffic/application/report.ts';
import { trafficRoutes } from '../../src/modules/traffic/http/report-routes.ts';

const REPORTS_DOUBLE: TrafficReports = {
  read: () =>
    Promise.resolve({
      from: '2030-01-01',
      to: '2030-01-30',
      grain: 'day',
      timeZone: 'Asia/Riyadh',
      totals: { sessions: 0, visitors: 0, viewedProduct: 0, addedToCart: 0, reachedCheckout: 0, ordered: 0, orders: 0 },
      series: [],
      sources: [],
      campaigns: [],
      landingPages: [],
      products: [],
      devices: [],
    }),
};

export const TRAFFIC_ROUTE_PLUGINS: readonly RoutePlugin[] = [trafficRoutes({ reports: REPORTS_DOUBLE })];
