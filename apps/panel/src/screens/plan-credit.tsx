// The AI credit of the month (from the cost ledger) and the button that asks the platform for a bigger plan.
// The request is the owner's alone and there is one at a time: while one is open the button gives way to its date.
import type { ReactElement } from 'react';
import type { PlanOverview } from '../api/plan-api.ts';
import { usageLevel } from '../lib/usage.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

const MICRO = 1_000_000;

export function AiCredit({ ai }: { readonly ai: PlanOverview['ai'] }): ReactElement {
  const { lang, tr } = usePanel();
  const money = new Intl.NumberFormat(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const usd = (micro: number): string => money.format(micro / MICRO);
  const day = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' });
  const { usedMicroUsd: used, limitMicroUsd: limit } = ai;
  return (
    <div className="meter">
      <h3>{tr('plan.ai.title')}</h3>
      <p className="hint">{tr('plan.ai.hint')}</p>
      {limit === null ? (
        <p>{tr('plan.ai.nolimit', { used: usd(used) })}</p>
      ) : (
        <>
          <div className="meter-row">
            <span>{tr('plan.ai.of', { used: usd(used), limit: usd(limit) })}</span>
            <span>{tr('plan.ai.left', { left: usd(Math.max(0, limit - used)) })}</span>
          </div>
          <progress max={Math.max(limit, 1)} value={Math.min(used, limit)} data-level={usageLevel(used, limit)} aria-label={tr('plan.ai.meter')} />
        </>
      )}
      <p className="hint">{tr('plan.orders.cycle', { from: day.format(new Date(ai.monthStart)), to: day.format(new Date(ai.monthEnd)) })}</p>
    </div>
  );
}

export function UpgradeRequest({ requestedAt, onSent }: { readonly requestedAt: string | null; readonly onSent: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const day = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' });

  async function ask(): Promise<void> {
    if ((await action.run(() => api.plan.requestUpgrade(store.id))) === undefined) return;
    notify(tr('plan.upgrade.sent'));
    onSent();
  }

  return (
    <div className="card">
      <h2>{tr('plan.upgrade.title')}</h2>
      <p className="hint">{tr('plan.upgrade.hint')}</p>
      <ErrorNotice error={action.error} />
      {store.role !== 'owner' ? (
        <p className="notice">{tr('plan.upgrade.owner')}</p>
      ) : requestedAt !== null ? (
        <p className="notice" role="status">
          {tr('plan.upgrade.open', { date: day.format(new Date(requestedAt)) })}
        </p>
      ) : (
        <button type="button" className="primary" disabled={action.busy} onClick={() => void ask()}>
          {action.busy ? tr('plan.upgrade.sending') : tr('plan.upgrade.button')}
        </button>
      )}
    </div>
  );
}
