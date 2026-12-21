// The platform's numbers (spec 13.5, 18): stores, the orders and the value placed per day for 30 days (one table
// per currency, never summed across currencies), the AI spend of today against the daily cut-off (which an admin may
// set here), the stores near or over their monthly order allowance, and the build success rate. Counts only.
import type { ReactElement } from 'react';
import { money, useConsole, type Lang } from '../i18n.ts';
import { currencyName, minorMoney } from '../money.ts';
import { Metrics } from '../schemas.ts';
import { Empty, Loaded, useLoad, when } from '../ui.tsx';
import { CapForm } from './cap.tsx';

type Data = ReturnType<typeof Metrics.parse>;

function rate(build: Data['buildSuccess']): string | undefined {
  return build.ratePermille === undefined || build.ratePermille === null ? undefined : `${String(Math.floor(build.ratePermille / 10))}.${String(build.ratePermille % 10)}%`;
}

function Tile({ label, value }: { readonly label: string; readonly value: number }): ReactElement {
  return (
    <div className="card tile">
      <div className="hint">{label}</div>
      <strong className="big">{value}</strong>
    </div>
  );
}

function DaysOf({ currency, data, lang }: { readonly currency: string; readonly data: Data; readonly lang: Lang }): ReactElement {
  const { tr } = useConsole();
  const total = data.totals.find((t) => t.currency === currency);
  return (
    <div className="card">
      <h3>{currencyName(currency, lang)}</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{tr('metrics.day')}</th>
              <th>{tr('metrics.orders')}</th>
              <th>{tr('metrics.value')}</th>
            </tr>
          </thead>
          <tbody>
            {data.daily
              .filter((d) => d.currency === currency)
              .map((d) => (
                <tr key={d.day}>
                  <td dir="ltr">{d.day}</td>
                  <td>{d.orders}</td>
                  <td>{minorMoney(d.totalMinor, currency, lang)}</td>
                </tr>
              ))}
          </tbody>
          {total === undefined ? null : (
            <tfoot>
              <tr>
                <th>{tr('metrics.total')}</th>
                <th>{total.orders}</th>
                <th>{minorMoney(total.totalMinor, currency, lang)}</th>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

export function MetricsScreen(): ReactElement {
  const { http, lang, tr } = useConsole();
  const loader = useLoad(() => http.get('/v1/admin/metrics', Metrics), 'metrics');
  return (
    <section aria-labelledby="h">
      <div className="page-head">
        <h1 id="h">{tr('metrics.title')}</h1>
        <button type="button" className="bordered" onClick={loader.reload}>
          {tr('state.retry')}
        </button>
      </div>
      <Loaded loader={loader}>
        {(m) => {
          const cap = BigInt(m.ai.capMicroUsd);
          const percent = cap === 0n ? 0 : Number((BigInt(m.ai.todayMicroUsd) * 100n) / cap);
          const build = rate(m.buildSuccess);
          return (
            <>
              <h2>{tr('stores.title')}</h2>
              <div className="tiles">
                <Tile label={tr('metrics.stores.active')} value={m.stores.active} />
                <Tile label={tr('metrics.stores.pending')} value={m.stores.pendingReview} />
                <Tile label={tr('metrics.stores.suspended')} value={m.stores.suspended} />
                <Tile label={tr('metrics.stores.new7')} value={m.stores.newLast7} />
                <Tile label={tr('metrics.stores.new30')} value={m.stores.newLast30} />
              </div>

              <h2>{tr('metrics.sales.title')}</h2>
              <p className="hint">{tr('metrics.sales.note')}</p>
              {m.totals.length === 0 ? <Empty text={tr('metrics.sales.empty')} /> : m.totals.map((t) => <DaysOf key={t.currency} currency={t.currency} data={m} lang={lang} />)}

              <h2>{tr('metrics.ai.title')}</h2>
              <div className="card">
                <p>
                  {tr('metrics.ai.spent')}: <strong dir="ltr">{money(m.ai.todayMicroUsd)}</strong> ({tr('metrics.ai.percent', { percent })})
                </p>
                <p className="hint">{m.ai.capIsDefault ? tr('metrics.ai.default') : tr('metrics.ai.set')}</p>
                <CapForm capMicroUsd={m.ai.capMicroUsd} onSaved={loader.reload} />
              </div>

              <h2>{tr('metrics.near.title')}</h2>
              {m.nearAllowance.length === 0 ? (
                <Empty text={tr('metrics.near.empty')} />
              ) : (
                <div className="table-wrap">
                  <table>
                    <tbody>
                      {m.nearAllowance.map((s) => (
                        <tr key={s.storeId}>
                          <td>
                            <a href={`#/stores/${s.storeId}`}>{s.storeName}</a>
                          </td>
                          <td>{tr('metrics.near.used', { used: s.used, allowance: s.allowance })}</td>
                          <td>{s.percent > 100 ? <span className="pill fail">{tr('metrics.near.over')}</span> : <span className="pill warn">{s.percent}%</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <h2>{tr('metrics.build.title')}</h2>
              <div className="card">
                <p>
                  {tr('health.buildSuccess')}:{' '}
                  <strong>{build === undefined ? tr('health.buildSuccess.none') : `${build} (${String(m.buildSuccess.sample)})`}</strong>
                  {m.buildSuccess.firing ? <span className="pill fail">{tr('health.buildSuccess.alert')}</span> : null}
                </p>
                <p className="hint">{tr('health.checked', { time: when(m.generatedAt, lang) })}</p>
              </div>
            </>
          );
        }}
      </Loaded>
    </section>
  );
}
