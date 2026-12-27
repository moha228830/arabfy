// The report routes (spec 18.10). Reading a report needs `read_reports`; an export of products, orders or shoppers needs the
// right that reads that data, and of a report `read_reports`. The download link is public: its signature is its only credential.
import { z } from 'zod';
import { AppError } from '../../../kernel/errors.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import { EXPORT_KINDS } from '../../export/index.ts';
import { scopeOfExport, type ReportExportService } from '../application/export-service.ts';
import { PERIODS, REPORT_KINDS, type ReportService } from '../application/service.ts';

export interface ReportRoutesDeps {
  readonly reports: ReportService;
  readonly exports: ReportExportService;
}

export const DOWNLOAD_PATH = '/v1/report-exports/:storeId/:exportId/file';

const RANGE = { from: z.string().max(10).optional(), to: z.string().max(10).optional(), by: z.enum(PERIODS).optional(), lang: z.enum(['ar', 'en']).optional() };
const QUERY = z.object(RANGE);
const BODY = z.object(RANGE).strict();
const LINK = z.object({ storeId: z.uuid(), exportId: z.uuid(), expires: z.string().regex(/^\d{1,15}$/u), signature: z.string().regex(/^[0-9a-f]{64}$/u) });

export function reportRoutes({ reports, exports }: ReportRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    for (const kind of REPORT_KINDS) {
      routes.get(`/v1/stores/:storeId/reports/${kind}`, { kind: 'store', scope: 'read_reports', storeParam: 'storeId' }, async ({ actor, request, reply }) => {
        const view = await reports.read(actor, kind, parseInput(QUERY, request.query));
        return reply.header('cache-control', 'no-store').send(view);
      });
    }
    for (const kind of [...REPORT_KINDS, ...EXPORT_KINDS]) {
      const scope = scopeOfExport(kind);
      if (scope === undefined) continue;
      const access = { kind: 'store', scope, storeParam: 'storeId' } as const;
      routes.post(`/v1/stores/:storeId/report-exports/${kind}`, access, async ({ actor, request, reply }) => {
        const view = await exports.request(actor, kind, parseInput(BODY, request.body ?? {}));
        return reply.status(202).send({ export: view });
      });
      routes.get(`/v1/stores/:storeId/report-exports/${kind}`, access, async ({ actor, reply }) => {
        const view = await exports.latest(actor, kind);
        return reply.header('cache-control', 'no-store').send({ export: view });
      });
    }
    routes.get(DOWNLOAD_PATH, { kind: 'public' }, async ({ request, reply }) => {
      const parsed = LINK.safeParse(Object.assign({}, request.params, request.query));
      if (!parsed.success) throw new AppError('not_found', 'reports.link_invalid');
      const file = await exports.download(parsed.data.storeId, parsed.data.exportId, parsed.data.expires, parsed.data.signature);
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="${file.filename}"`)
        .header('cache-control', 'no-store')
        .send(Buffer.from(file.bytes));
    });
  };
}
