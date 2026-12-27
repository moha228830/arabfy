// The reports the hub lists, as one plain array: another part of the panel adds its report by adding an entry here.
import type { MessageKey } from '../lib/i18n.ts';
import type { Route } from '../lib/router.ts';

export interface ReportEntry {
  readonly key: string;
  readonly label: MessageKey;
  readonly hint: MessageKey;
  readonly route: (storeId: string) => Route;
}

const report = (kind: ReportKind): ReportEntry => ({
  key: kind,
  label: `reports.kind.${kind}`,
  hint: `reports.hint.${kind}`,
  route: (storeId) => ({ screen: 'report', storeId, kind }),
});

export const REPORT_KINDS = ['sales', 'products', 'variants', 'collections', 'payments', 'refunds', 'discounts', 'carriers', 'customers', 'top-customers', 'tax'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const REPORTS: readonly ReportEntry[] = REPORT_KINDS.map(report);
