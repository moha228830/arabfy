// The admin route of the product metrics (spec 18): `GET /v1/admin/metrics/product`.
// A platform_admin route on the admin host's cookie session, read only.
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { ProductMetricsService } from '../application/product-metrics.ts';

export interface MetricsRoutesDeps {
  readonly metrics: ProductMetricsService;
}

export function metricsRoutes({ metrics }: MetricsRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get('/v1/admin/metrics/product', { kind: 'platform_admin', credential: 'admin_cookie' }, ({ principal }) => metrics.read(principal));
  };
}
