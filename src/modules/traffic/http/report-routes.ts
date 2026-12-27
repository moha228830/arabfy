// The merchant's read of their visitors (spec 18.11, TRF-12): for whoever holds `read_traffic`.
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { TrafficReports } from '../application/report.ts';

const QUERY = z.strictObject({ from: z.string().max(10).optional(), to: z.string().max(10).optional(), grain: z.string().max(10).optional() });

export function trafficRoutes({ reports }: { readonly reports: TrafficReports }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get('/v1/stores/:storeId/traffic/report', { kind: 'store', scope: 'read_traffic', storeParam: 'storeId' }, async ({ actor, request, reply }) => {
      const view = await reports.read(actor, parseInput(QUERY, request.query));
      return reply.header('cache-control', 'no-store').send(view);
    });
  };
}
