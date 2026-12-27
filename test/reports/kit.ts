// Shared set-up for the m25 tests: the real orders, tax and checkout modules on Postgres (test/tax/kit.ts), the report consumer on
// a real dispatcher, and the report, maintenance and export services. `settle` delivers every waiting event, as the background would.
import type { Actor } from '../../src/kernel/actor.ts';
import { createDispatcher, type Dispatcher } from '../../src/kernel/events/index.ts';
import { headersOf } from '../../src/modules/export/index.ts';
import { createPostgresExportPages } from '../../src/modules/export/infra/postgres-export.ts';
import { createS3BlobStore } from '../../src/modules/media/infra/s3-blob-store.ts';
import { createS3Client } from '../../src/modules/media/infra/s3-client.ts';
import { createMaintenance, createReportConsumer, REPORT_EVENT_TYPES, createReportExportService, createReportService, type Maintenance, type ReportExportService, type ReportService, type ReportView } from '../../src/modules/reports/index.ts';
import { createPostgresMaintenance, orderCounter } from '../../src/modules/reports/infra/postgres-aggregate.ts';
import { createPostgresExportJobs } from '../../src/modules/reports/infra/postgres-export-jobs.ts';
import { createPostgresReportReader } from '../../src/modules/reports/infra/postgres-reader.ts';
import { createTestBucket, type TestBucket } from '../support/object-store.ts';
import { createTaxKit, type TaxKit, type TaxShop } from '../tax/kit.ts';

export type { TaxShop } from '../tax/kit.ts';

export interface ReportKit extends TaxKit {
  readonly reports: ReportService;
  readonly maintenance: Maintenance;
  readonly mismatches: { readonly storeId: string; readonly day: string }[];
  readonly exports: ReportExportService;
  readonly bucket: TestBucket;
  readonly dispatcher: Dispatcher;
  settle(): Promise<void>;
  /** A report of the shop, after every event was delivered. */
  report(shop: TaxShop, kind: string, from: string, to: string, more?: { by?: 'day' | 'week' | 'month'; lang?: 'ar' | 'en' }): Promise<ReportView>;
  /** Moves the fixed clock to an instant. */
  at(instant: string): void;
}

export async function createReportKit(options: { readonly pageSize?: number } = {}): Promise<ReportKit> {
  const kit = await createTaxKit();
  const td = kit.http.h.td;
  const clock = kit.http.h.clock;
  const bucket = await createTestBucket();
  const dispatcher = createDispatcher({ db: td.db, clock });
  dispatcher.register(createReportConsumer(orderCounter));
  const reports = createReportService({ reader: createPostgresReportReader(td.db), clock });
  const mismatches: { storeId: string; day: string }[] = [];
  const maintenance = createMaintenance({ repository: createPostgresMaintenance(td.db), mismatch: (storeId, day) => mismatches.push({ storeId, day }) });
  const pages = createPostgresExportPages(td.db);
  const exports = createReportExportService({
    jobs: createPostgresExportJobs(td.db),
    files: createS3BlobStore({ client: createS3Client(bucket.settings), bucket: bucket.settings.bucket }),
    lists: { headers: headersOf, page: (storeId, kind, cursor, limit) => pages.page(storeId, kind, cursor, limit) },
    reports,
    clock,
    ...(options.pageSize === undefined ? {} : { pageSize: options.pageSize }),
  });

  // Only the types the reports listen to: an event no consumer listens to is never marked done.
  async function settle(): Promise<void> {
    for (let round = 0; round < 500; round += 1) {
      await dispatcher.runOnce();
      const waiting = await kit.rows<{ type: string; last_error: string | null }>('SELECT type, last_error FROM outbox_events WHERE done_at IS NULL AND type = ANY($1) LIMIT 3', [REPORT_EVENT_TYPES]);
      if (waiting.length === 0) return;
      if (waiting.some((w) => w.last_error !== null)) throw new Error(`events failed: ${JSON.stringify(waiting)}`);
    }
    throw new Error('the outbox did not settle');
  }

  return {
    ...kit,
    reports,
    maintenance,
    mismatches,
    exports,
    bucket,
    dispatcher,
    settle,
    async report(shop, kind, from, to, more = {}) {
      await settle();
      const actor: Actor = shop.merchant.actor;
      return reports.read(actor, kind, { from, to, ...more });
    },
    at: (instant) => clock.set(instant),
    async close() {
      await bucket.drop();
      await kit.close();
    },
  };
}
