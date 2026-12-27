// Milestone 25 part A put together (spec 18.10): the reports on their aggregate tables, the consumer and the jobs that keep
// them, the background exports and their routes.
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import type { Dictionary, Language } from '../kernel/http/messages.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import { headersOf } from '../modules/export/index.ts';
import { createPostgresExportPages } from '../modules/export/infra/postgres-export.ts';
import type { BlobStore } from '../modules/media/application/ports.ts';
import { createMaintenance, createReportConsumer, createReportExportService, createReportService, type Maintenance, type ReportExportService, type ReportService } from '../modules/reports/index.ts';
import { REPORTS_MESSAGES } from '../modules/reports/http/messages.ts';
import { reportRoutes } from '../modules/reports/http/report-routes.ts';
import { createPostgresMaintenance, orderCounter } from '../modules/reports/infra/postgres-aggregate.ts';
import { createPostgresExportJobs } from '../modules/reports/infra/postgres-export-jobs.ts';
import { createPostgresReportReader } from '../modules/reports/infra/postgres-reader.ts';
import type { EventConsumer } from '../kernel/events/index.ts';
import { logLine } from './log.ts';

export interface M25Composition {
  readonly reports: ReportService;
  readonly exports: ReportExportService;
  readonly maintenance: Maintenance;
  readonly consumer: EventConsumer;
  readonly plugins: readonly RoutePlugin[];
  readonly messages: Readonly<Record<Language, Dictionary>>;
}

export function composeM25(input: { readonly db: Database; readonly clock: Clock; readonly files: BlobStore; readonly mismatch?: (() => void) | undefined }): M25Composition {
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
  return { reports, exports, maintenance, consumer: createReportConsumer(orderCounter), plugins: [reportRoutes({ reports, exports })], messages: REPORTS_MESSAGES };
}
