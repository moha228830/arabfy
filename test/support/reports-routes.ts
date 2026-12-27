// The reports module's route plugin with test doubles for its use cases, for the generated route tests (TEN-4, TEN-5, SEC-3,
// PLT-1, PLT-3). The doubles answer a fixed value and never touch a database: what the routes do with the real use cases is asked
// over HTTP in test/reports/routes.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { reportRoutes } from '../../src/modules/reports/http/report-routes.ts';
import type { ExportView, ReportExportService, ReportView } from '../../src/modules/reports/index.ts';

const ID = '99999999-9999-4999-8999-999999999999';

const VIEW: ReportView = { kind: 'sales', currency: 'SAR', timeZone: 'Asia/Riyadh', from: '2030-01-01', to: '2030-01-31', by: 'day', columns: [], chart: 'net', rows: [], totals: null, previous: null };
const EXPORT: ExportView = { id: ID, kind: 'sales', status: 'queued', filename: '', createdAt: new Date('2030-01-01T00:00:00.000Z'), expiresAt: null, downloadPath: null };

const EXPORTS_DOUBLE: ReportExportService = {
  request: () => Promise.resolve(EXPORT),
  latest: () => Promise.resolve(EXPORT),
  download: () => Promise.resolve({ filename: 'double.csv', bytes: new Uint8Array() }),
  runDue: () => Promise.resolve(0),
  sweep: () => Promise.resolve(0),
};

export const REPORTS_ROUTE_PLUGINS: readonly RoutePlugin[] = [reportRoutes({ reports: { read: () => Promise.resolve(VIEW) }, exports: EXPORTS_DOUBLE })];

/** The public download route carries its ids in the path and its own credential: covered by name. */
export const REPORTS_EXPLICIT_COVERAGE: Readonly<Record<string, string>> = {
  'GET /v1/report-exports/:storeId/:exportId/file': 'test/reports/routes.test.ts',
};
