// The plan and what the store used, and the three CSV exports (spec 14). It is handed the plan calls and
// the language, so registering it is one route and one link (see api/plan-api.ts). A bar shows each limit;
// the order allowance says plainly that the store keeps selling when it is passed.
import { useEffect, useState, type ReactElement } from 'react';
import type { ExportKind, PlanApi, PlanOverview } from '../api/plan-api.ts';
import { planText, type PlanKey } from '../strings/plan.ts';

type Lang = 'ar' | 'en';

const MB = 1024 * 1024;
const EXPORTS: readonly { readonly kind: ExportKind; readonly label: PlanKey }[] = [
  { kind: 'products', label: 'export.products' },
  { kind: 'orders', label: 'export.orders' },
  { kind: 'shoppers', label: 'export.shoppers' },
];

function Meter({ label, used, limit, lang }: { readonly label: string; readonly used: number; readonly limit: number | null; readonly lang: Lang }): ReactElement {
  const shown = limit === null ? planText(lang, 'plan.unlimited') : String(limit);
  return (
    <div className="meter">
      <div className="meter-row">
        <span>{label}</span>
        <span dir="ltr">{planText(lang, 'plan.of', { used, limit: shown })}</span>
      </div>
      {limit === null ? null : <progress max={limit} value={Math.min(used, limit)} aria-label={label} />}
    </div>
  );
}


function saveAs(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function PlanUsageScreen({ api, storeId, lang }: { readonly api: PlanApi; readonly storeId: string; readonly lang: Lang }): ReactElement {
  const [overview, setOverview] = useState<PlanOverview | undefined>(undefined);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    api.overview(storeId).then(
      (value) => {
        if (current) setOverview(value);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [api, storeId]);

  async function download(kind: ExportKind): Promise<void> {
    try {
      const file = await api.exportFile(storeId, kind, lang);
      saveAs(file.filename, file.text);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  const day = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' });
  return (
    <section aria-labelledby="plan-title">
      <h1 id="plan-title">{planText(lang, 'plan.title')}</h1>
      {failed ? (
        <p className="notice error" role="alert">
          {planText(lang, 'export.failed')}
        </p>
      ) : null}
      {overview === undefined ? null : (
        <>
          <p>{planText(lang, 'plan.current', { name: lang === 'ar' ? overview.plan.nameAr : overview.plan.nameEn })}</p>
          <p className="hint">{planText(lang, 'plan.hint')}</p>
          <Meter lang={lang} label={planText(lang, 'plan.orders')} used={overview.usage.orders.used} limit={overview.usage.orders.allowance} />
          <p className="hint">{planText(lang, 'plan.orders.cycle', { from: day.format(new Date(overview.usage.orders.cycleStart)), to: day.format(new Date(overview.usage.orders.cycleEnd)) })}</p>
          {overview.usage.orders.alerted.length === 0 ? null : (
            <p className="notice" role="status">
              {planText(lang, 'plan.orders.notice', { percent: Math.max(...overview.usage.orders.alerted) })}
            </p>
          )}
          {overview.usage.orders.overage === 0 ? null : <p className="notice">{planText(lang, 'plan.orders.over', { count: overview.usage.orders.overage })}</p>}
          <Meter lang={lang} label={planText(lang, 'plan.products')} used={overview.usage.products} limit={overview.plan.limits.products} />
          <Meter lang={lang} label={planText(lang, 'plan.staff')} used={overview.usage.staff} limit={overview.plan.limits.staff} />
          <Meter lang={lang} label={planText(lang, 'plan.stores')} used={overview.usage.stores} limit={overview.plan.limits.stores} />
          <Meter
            lang={lang}
            label={planText(lang, 'plan.storage')}
            used={Math.ceil(overview.usage.storageBytes / MB)}
            limit={overview.plan.limits.storageBytes === null ? null : Math.floor(overview.plan.limits.storageBytes / MB)}
          />
        </>
      )}
      <h2>{planText(lang, 'export.title')}</h2>
      <p className="hint">{planText(lang, 'export.hint')}</p>
      <div className="actions">
        {EXPORTS.map((entry) => (
          <button key={entry.kind} type="button" className="bordered" onClick={() => void download(entry.kind)}>
            {planText(lang, entry.label)}
          </button>
        ))}
      </div>
    </section>
  );
}
