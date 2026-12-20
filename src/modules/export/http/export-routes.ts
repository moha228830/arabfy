// The export routes (spec 14): GET /v1/stores/:storeId/export/<products|orders|shoppers>, a CSV download.
// Each is declared with the scope that reads the same data in the panel; the use case asks for it again.
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import { EXPORT_KINDS, EXPORT_SCOPE, type ExportService } from '../application/service.ts';

export interface ExportRoutesDeps {
  readonly exports: ExportService;
}

const QUERY = z.object({ lang: z.enum(['ar', 'en']).optional() });

export function exportRoutes({ exports }: ExportRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    for (const kind of EXPORT_KINDS) {
      routes.get(`/v1/stores/:storeId/export/${kind}`, { kind: 'store', scope: EXPORT_SCOPE[kind], storeParam: 'storeId' }, async ({ actor, request, reply }) => {
        const { lang } = parseInput(QUERY, request.query);
        const file = await exports.exportCsv(actor, kind, lang);
        return reply
          .header('content-type', 'text/csv; charset=utf-8')
          .header('content-disposition', `attachment; filename="${file.filename}"`)
          .header('cache-control', 'no-store')
          .send(file.body);
      });
    }
  };
}
