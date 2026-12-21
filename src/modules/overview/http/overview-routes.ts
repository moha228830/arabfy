// The panel home's one read (spec 13.4): `GET /v1/stores/:storeId/overview`, for whoever may read orders.
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { OverviewService } from '../application/service.ts';

export interface OverviewRoutesDeps {
  readonly overview: OverviewService;
}

export function overviewRoutes({ overview }: OverviewRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get('/v1/stores/:storeId/overview', { kind: 'store', scope: 'read_orders', storeParam: 'storeId' }, async ({ actor, reply }) => {
      const view = await overview.read(actor);
      // Numbers of the moment: not kept by any cache on the way.
      return reply.header('cache-control', 'no-store').send(view);
    });
  };
}
