// The report and export calls of the panel (spec 18.10): a report is read, an export is asked for and then looked at until its
// file is ready; the file is fetched by the signed link the server gives.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const Row = z.record(z.string(), z.string());

export const ReportView = z.object({
  kind: z.string(),
  currency: z.string(),
  from: z.string(),
  to: z.string(),
  by: z.enum(['day', 'week', 'month']),
  columns: z.array(z.object({ key: z.string(), type: z.enum(['text', 'date', 'number', 'money']) })),
  chart: z.string(),
  rows: z.array(Row),
  totals: Row.nullable(),
  previous: Row.nullable(),
});
export type ReportView = z.infer<typeof ReportView>;

export const ExportView = z.object({ id: z.string(), status: z.enum(['queued', 'running', 'ready', 'failed', 'expired']), filename: z.string(), downloadPath: z.string().nullable() });
export type ExportView = z.infer<typeof ExportView>;

export interface ReportRange {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly by?: 'day' | 'week' | 'month' | undefined;
}

export interface ReportsApi {
  read(storeId: string, kind: string, range: ReportRange, lang: 'ar' | 'en'): Promise<ReportView>;
  requestExport(storeId: string, kind: string, range: ReportRange, lang: 'ar' | 'en'): Promise<{ readonly export: ExportView }>;
  latestExport(storeId: string, kind: string): Promise<{ readonly export: ExportView | null }>;
}

const store = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}`;

export function createReportsApi(http: Http): ReportsApi {
  return {
    read: (storeId, kind, range, lang) => {
      const query = new URLSearchParams({ lang });
      for (const [key, value] of Object.entries(range)) if (value !== undefined && value !== '') query.set(key, String(value));
      return http.json('GET', `${store(storeId)}/reports/${encodeURIComponent(kind)}?${query.toString()}`, { schema: ReportView });
    },
    requestExport: (storeId, kind, range, lang) =>
      http.json('POST', `${store(storeId)}/report-exports/${encodeURIComponent(kind)}`, { body: { ...Object.fromEntries(Object.entries(range).filter(([, v]) => v !== undefined && v !== '')), lang }, schema: z.object({ export: ExportView }) }),
    latestExport: (storeId, kind) => http.json('GET', `${store(storeId)}/report-exports/${encodeURIComponent(kind)}`, { schema: z.object({ export: ExportView.nullable() }) }),
  };
}
