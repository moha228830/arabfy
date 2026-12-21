// The plan of a store's owner, on the store's page (spec 13.5, 14): the current plan and what the account uses
// against it, then a plan to move to and a written reason. The change is at once and audited. A downgrade under the
// account's use is allowed (nothing is deleted; the next add is refused) and the page says which limits are over.
import { Fragment, useState, type ReactElement } from 'react';
import { named, useConsole, type Lang } from '../i18n.ts';
import { PlanChanged, StorePlan } from '../schemas.ts';
import { ErrorLine, Field, Loaded, useAction, useLoad } from '../ui.tsx';

const MB = 1024 * 1024;
type Plan = StorePlan['current'];

function planName(plan: Plan, lang: Lang): string {
  return lang === 'ar' ? plan.nameAr : plan.nameEn;
}

export function PlanCard({ storeId }: { readonly storeId: string }): ReactElement {
  const { http, lang, notify, tr } = useConsole();
  const loader = useLoad(() => http.get(`/v1/admin/stores/${encodeURIComponent(storeId)}/plan`, StorePlan), `plan:${storeId}`);
  const [choice, setChoice] = useState('');
  const [reason, setReason] = useState('');
  const action = useAction(loader.reload);
  const limit = (value: number | null): string => (value === null ? tr('plan.unlimited') : String(value));
  return (
    <Loaded loader={loader}>
      {(plan) => {
        const target = choice === '' ? (plan.plans.find((p) => p.code !== plan.current.code)?.code ?? '') : choice;
        const names = (over: readonly string[]): string => over.map((name) => named(lang, 'plan.use.', name)).join(lang === 'ar' ? '، ' : ', ');
        const usage = [
          ['products', plan.usage.products, plan.current.limits.products],
          ['staff', plan.usage.staff, plan.current.limits.staff],
          ['stores', plan.usage.stores, plan.current.limits.stores],
        ] as const;
        return (
          <form
            className="card"
            aria-labelledby="plan-h"
            onSubmit={(e) => {
              e.preventDefault();
              void action
                .run(async () => {
                  const done = await http.send('PUT', `/v1/admin/stores/${encodeURIComponent(storeId)}/plan`, { plan: target, reason }, PlanChanged);
                  const gaps = { from: named(lang, 'plan.', done.from), to: named(lang, 'plan.', done.to), what: names(done.over) };
                  notify(done.over.length === 0 ? tr('plan.changed', gaps) : tr('plan.changed.over', gaps));
                  setReason('');
                  setChoice('');
                })
                .catch(() => undefined);
            }}
          >
            <h2 id="plan-h">{tr('plan.title')}</h2>
            <p className="hint">{tr('plan.hint')}</p>
            <dl className="facts">
              <dt>{tr('plan.current')}</dt>
              <dd>
                <strong>{planName(plan.current, lang)}</strong>
              </dd>
              {usage.map(([name, used, max]) => (
                <Fragment key={name}>
                  <dt>{named(lang, 'plan.use.', name)}</dt>
                  <dd>
                    {used} / {limit(max)}
                  </dd>
                </Fragment>
              ))}
              <dt>{tr('plan.use.storage')}</dt>
              <dd>
                {Math.round((plan.usage.storageBytes / MB) * 10) / 10} / {plan.current.limits.storageBytes === null ? tr('plan.unlimited') : Math.round((plan.current.limits.storageBytes / MB) * 10) / 10}
              </dd>
            </dl>
            {plan.over.length === 0 ? null : (
              <div className="notice error" role="alert">
                {tr('plan.over', { what: names(plan.over) })}
              </div>
            )}
            <div className="field">
              <label htmlFor="plan-choice">{tr('plan.choose')}</label>
              <select id="plan-choice" value={target} onChange={(e) => setChoice(e.target.value)}>
                {plan.plans
                  .filter((p) => p.code !== plan.current.code)
                  .map((p) => (
                    <option key={p.code} value={p.code}>
                      {planName(p, lang)}
                    </option>
                  ))}
              </select>
            </div>
            <Field label={tr('plan.reason')} value={reason} onChange={setReason} multiline required />
            <ErrorLine text={action.error} />
            <button type="submit" className="primary" disabled={action.busy || target === '' || reason.trim().length < 3}>
              {tr('plan.change')}
            </button>
          </form>
        );
      }}
    </Loaded>
  );
}
