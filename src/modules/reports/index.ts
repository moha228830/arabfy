// The reports module's public surface (spec 18.10): the report reads, the consumer and jobs that keep the aggregates, and
// the background exports.
export { createReportService } from './application/service.ts';
export type { ReportDeps, ReportQuery, ReportService, ReportView } from './application/service.ts';
export { createReportConsumer, REPORT_EVENT_TYPES } from './application/consumer.ts';
export { AGGREGATE_VERSION, createMaintenance } from './application/maintenance.ts';
export type { Maintenance } from './application/maintenance.ts';
export { COLUMNS, REPORT_KINDS } from './domain/reports.ts';
export type { ReportKind } from './domain/reports.ts';
export { createReportExportService, scopeOfExport, LIST_EXPORT_KINDS, KEEP_DAYS, LINK_MINUTES } from './application/export-service.ts';
export type { ReportExportService, ExportView } from './application/export-service.ts';
