// The plan and what the store used, and the three CSV exports (spec 14). A bar shows each limit; the
// order allowance says plainly that the store keeps selling when it is passed. An export is made in the
// background (spec 18.10): its button is off while the file is being made, then the file is offered.
import type { ReactElement } from 'react';
import type { PlanOverview } from '../api/plan-api.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { usageLevel } from '../lib/usage.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { ExportJob } from './export-job.tsx';
import { AiCredit, UpgradeRequest } from './plan-credit.tsx';

const MB = 1024 * 1024;
const EXPORTS: readonly { readonly kind: string; readonly label: MessageKey }[] = [
  { kind: 'list-products', label: 'export.products' },
  { kind: 'list-orders', label: 'export.orders' },
  { kind: 'list-shoppers', label: 'export.shoppers' },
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
  const { tr } = usePanel();
  return (
    <div className="card">
      <h2>{tr('export.title')}</h2>
      <p className="hint">{tr('export.hint')}</p>
      {EXPORTS.map((entry) => (
        <ExportJob key={entry.kind} kind={entry.kind} label={tr(entry.label)} />
      ))}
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
