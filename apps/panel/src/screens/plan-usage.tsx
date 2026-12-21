// The plan and what the store used, and the three CSV exports (spec 14). A bar shows each limit; the
// order allowance says plainly that the store keeps selling when it is passed. An export is one button
// that is off while its file is being made, so a second click cannot start a second download.
import { useState, type ReactElement } from 'react';
import type { ExportKind, PlanOverview } from '../api/plan-api.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { usageLevel } from '../lib/usage.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { AiCredit, UpgradeRequest } from './plan-credit.tsx';

const MB = 1024 * 1024;
const EXPORTS: readonly { readonly kind: ExportKind; readonly label: MessageKey }[] = [
  { kind: 'products', label: 'export.products' },
  { kind: 'orders', label: 'export.orders' },
  { kind: 'shoppers', label: 'export.shoppers' },
];

function Meter({ label, used, limit }: { readonly label: string; readonly used: number; readonly limit: number | null }): ReactElement {
  const { tr } = usePanel();
  const shown = limit === null ? tr('plan.unlimited') : String(limit);
  return (
    <div className="meter">
      <div className="meter-row">
        <span>{label}</span>
        <span>{tr('plan.of', { used, limit: shown })}</span>
      </div>
      {limit === null ? null : <progress max={limit} value={Math.min(used, limit)} data-level={usageLevel(used, limit)} aria-label={label} />}
    </div>
  );
}

function saveAs(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function Usage({ overview }: { readonly overview: PlanOverview }): ReactElement {
  const { lang, tr } = usePanel();
  const day = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' });
  const { plan, usage } = overview;
  return (
    <div className="card">
      <h2>{tr('plan.current', { name: lang === 'ar' ? plan.nameAr : plan.nameEn })}</h2>
      <p className="hint">{tr('plan.hint')}</p>
      <Meter label={tr('plan.orders')} used={usage.orders.used} limit={usage.orders.allowance} />
      <p className="hint">{tr('plan.orders.cycle', { from: day.format(new Date(usage.orders.cycleStart)), to: day.format(new Date(usage.orders.cycleEnd)) })}</p>
      {usage.orders.alerted.length === 0 ? null : (
        <p className="notice" role="status">
          {tr('plan.orders.notice', { percent: Math.max(...usage.orders.alerted) })}
        </p>
      )}
      {usage.orders.overage === 0 ? null : <p className="notice warn">{tr('plan.orders.over', { count: usage.orders.overage })}</p>}
      <Meter label={tr('plan.products')} used={usage.products} limit={plan.limits.products} />
      <Meter label={tr('plan.staff')} used={usage.staff} limit={plan.limits.staff} />
      <Meter label={tr('plan.stores')} used={usage.stores} limit={plan.limits.stores} />
      <Meter label={tr('plan.storage')} used={Math.ceil(usage.storageBytes / MB)} limit={plan.limits.storageBytes === null ? null : Math.floor(plan.limits.storageBytes / MB)} />
      <AiCredit ai={overview.ai} />
    </div>
  );
}

function Exports(): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const { lang } = usePanel();
  const action = useAction();
  const [kind, setKind] = useState<ExportKind | undefined>(undefined);

  async function download(next: ExportKind): Promise<void> {
    setKind(next);
    const file = await action.run(() => api.plan.exportFile(store.id, next, lang));
    setKind(undefined);
    if (file === undefined) return;
    saveAs(file.filename, file.text);
    notify(tr('export.done', { name: file.filename }));
  }

  return (
    <div className="card">
      <h2>{tr('export.title')}</h2>
      <p className="hint">{tr('export.hint')}</p>
      <ErrorNotice error={action.error} />
      <div className="actions">
        {EXPORTS.map((entry) => (
          <button key={entry.kind} type="button" className="bordered" disabled={action.busy} data-export={entry.kind} onClick={() => void download(entry.kind)}>
            {kind === entry.kind ? tr('export.busy') : tr(entry.label)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function PlanUsageScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.plan.overview(store.id), `plan:${store.id}`);
  return (
    <>
      <PageHead title={tr('plan.title')} />
      <Loaded loader={loader}>
        {(overview) => (
          <>
            <Usage overview={overview} />
            <UpgradeRequest requestedAt={overview.upgradeRequestedAt} onSent={loader.reload} />
          </>
        )}
      </Loaded>
      <Exports />
    </>
  );
}
