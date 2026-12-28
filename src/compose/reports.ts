// The reports feature (spec 18.10): the reports on their aggregate tables, the consumer and the jobs that keep them,
// the background exports and their routes.
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { headersOf } from '../modules/export/index.ts';
import { createPostgresExportPages } from '../modules/export/infra/postgres-export.ts';
import type { BlobStore } from '../modules/media/application/ports.ts';
import { createMaintenance, createReportConsumer, createReportExportService, createReportService, type Maintenance, type ReportExportService, type ReportService } from '../modules/reports/index.ts';
import { REPORTS_MESSAGES } from '../modules/reports/http/messages.ts';
import { reportRoutes } from '../modules/reports/http/report-routes.ts';
import { createPostgresMaintenance, orderCounter } from '../modules/reports/infra/postgres-aggregate.ts';
import { createPostgresExportJobs } from '../modules/reports/infra/postgres-export-jobs.ts';
import { createPostgresReportReader } from '../modules/reports/infra/postgres-reader.ts';
import type { Feature } from './feature.ts';
import { logLine } from './log.ts';

export interface ReportsComposition {
  readonly reports: ReportService;
  readonly exports: ReportExportService;
  readonly maintenance: Maintenance;
  readonly feature: Feature;
}

export function composeReports(input: { readonly db: Database; readonly clock: Clock; readonly files: BlobStore; readonly mismatch?: (() => void) | undefined }): ReportsComposition {
  const { db, clock, files } = input;
  const reports = createReportService({ reader: createPostgresReportReader(db), clock });
  const pages = createPostgresExportPages(db);
  const exports = createReportExportService({
    jobs: createPostgresExportJobs(db),
    files,
    lists: { headers: headersOf, page: (storeId, kind, cursor, limit) => pages.page(storeId, kind, cursor, limit) },
    reports,
    clock,
  });
  const maintenance = createMaintenance({
    repository: createPostgresMaintenance(db),
    mismatch: (storeId, day) => {
      logLine('reports.mismatch', { store_id: storeId, day });
      input.mismatch?.();
    },
  });
  const feature: Feature = {
    id: 'reports',
    routes: [reportRoutes({ reports, exports })],
    messages: REPORTS_MESSAGES,
    consumers: [createReportConsumer(orderCounter)],
    jobs: [
      { name: 'reports_backfill', run: () => maintenance.backfill(), every: 'reportsBackfillMs' },
      { name: 'reports_verify', run: () => maintenance.verify(), first: 'retentionFirstMs', every: 'reportsVerifyMs' },
      { name: 'report_exports', run: () => exports.runDue(), every: 'exportsMs' },
      { name: 'report_export_sweep', run: () => exports.sweep(), first: 'retentionFirstMs', every: 'idempotencySweepMs' },
    ],
  };
  return { reports, exports, maintenance, feature };
}
