// The reports the hub lists, as one plain array: another part of the panel adds its report by adding an entry here.
import type { MessageKey } from '../lib/i18n.ts';
import type { StoreSummary } from '../api/schemas.ts';
import { canOpen } from '../lib/access.ts';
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

export const REPORTS: readonly ReportEntry[] = [...REPORT_KINDS.map(report), { key: 'traffic', label: 'traffic.title', hint: 'traffic.hub.hint', route: (storeId) => ({ screen: 'traffic', storeId }) }];

/** The reports a member may open: the hub never offers a report the server would turn away (the visits need `read_traffic`). */
export function reportsFor(store: Pick<StoreSummary, 'role' | 'scopes'>, storeId: string): readonly ReportEntry[] {
  return REPORTS.filter((entry) => canOpen(store, entry.route(storeId).screen));
}
