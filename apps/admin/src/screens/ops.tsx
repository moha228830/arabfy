// The admin's lists: requests, the sign-up list, build jobs with usage and the daily cap, the audit log, health.
import { useState, type ReactElement } from 'react';
import { Allowlist, AuditPage, Health, JobPage, RequestPage, type RequestRow, Usage } from '../schemas.ts';
import { money, named, useConsole } from '../i18n.ts';
import { Empty, ErrorLine, Field, Loaded, Pager, StatusPill, useAction, useLoad, when } from '../ui.tsx';

const LIMIT = 25;
type Next = RequestRow['status'];

export function RequestsScreen(): ReactElement {
  const { http, lang, tr } = useConsole();
  const [status, setStatus] = useState('pending');
  const [offset, setOffset] = useState(0);
  const loader = useLoad(() => http.get('/v1/admin/requests', RequestPage, { status, limit: LIMIT, offset }), `requests:${status}:${String(offset)}`);
  const action = useAction(loader.reload);
  const mark = (id: string, next: Next): void => void action.run(() => http.do('POST', `/v1/admin/requests/${encodeURIComponent(id)}/status`, { status: next }));
  return (
    <section aria-labelledby="h">
      <div className="page-head">
        <h1 id="h">{tr('requests.title')}</h1>
      </div>
      <select
        aria-label={tr('jobs.state')}
        value={status}
        onChange={(e) => {
          setOffset(0);
          setStatus(e.target.value);
        }}
      >
        {(['pending', 'replied', 'closed'] as const).map((s) => (
          <option key={s} value={s}>
            {s === 'closed' ? tr('status.closedRequest') : named(lang, 'status.', s)}
          </option>
        ))}
      </select>
      <ErrorLine text={action.error} />
      <Loaded loader={loader}>
        {(page) =>
          page.items.length === 0 ? (
            <Empty text={tr('state.empty')} />
          ) : (
            <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{tr('requests.need')}</th>
                      <th>{tr('requests.phone')}</th>
                      <th>{tr('jobs.state')}</th>
                      <th>{tr('stores.created')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <strong>{r.name ?? ''}</strong> <small>{named(lang, 'kind.', r.kind)}</small>
                          <div>{r.need}</div>
                        </td>
                        <td dir="ltr">{r.phone}</td>
                        <td>
                          <StatusPill status={r.status} />
                        </td>
                        <td>{when(r.createdAt, lang)}</td>
                        <td className="row">
                          {r.status === 'pending' ? (
                            <button type="button" className="bordered" disabled={action.busy} onClick={() => mark(r.id, 'replied')}>
                              {tr('requests.markReplied')}
                            </button>
                          ) : null}
                          {r.status === 'closed' ? (
                            <button type="button" className="bordered" disabled={action.busy} onClick={() => mark(r.id, 'pending')}>
                              {tr('requests.markPending')}
                            </button>
                          ) : (
                            <button type="button" className="bordered" disabled={action.busy} onClick={() => mark(r.id, 'closed')}>
                              {tr('requests.markClosed')}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager offset={offset} limit={LIMIT} total={page.total} onChange={setOffset} />
            </>
          )
        }
      </Loaded>
    </section>
  );
}

export function AllowlistScreen(): ReactElement {
  const { http, tr } = useConsole();
  const loader = useLoad(() => http.get('/v1/admin/allowlist', Allowlist), 'allowlist');
  const [email, setEmail] = useState('');
  const action = useAction(loader.reload);
  return (
    <section aria-labelledby="h">
      <div className="page-head">
        <h1 id="h">{tr('allow.title')}</h1>
      </div>
      <ErrorLine text={action.error} />
      <Loaded loader={loader}>
        {(list) => (
          <>
            <div className="card">
              <label htmlFor="mode">{tr('allow.mode')}</label>{' '}
              <select id="mode" value={list.mode} disabled={action.busy} onChange={(e) => void action.run(() => http.do('PUT', '/v1/admin/signup-mode', { mode: e.target.value }))}>
                <option value="list">{tr('allow.mode.list')}</option>
                <option value="open">{tr('allow.mode.open')}</option>
              </select>
            </div>
            <form
              className="card"
              onSubmit={(e) => {
                e.preventDefault();
                void action.run(async () => {
                  await http.do('POST', '/v1/admin/allowlist', { email: email.trim() });
                  setEmail('');
                });
              }}
            >
              <Field label={tr('allow.add')} type="email" value={email} onChange={setEmail} dir="ltr" required />
              <button type="submit" className="primary" disabled={action.busy}>
                {tr('allow.add')}
              </button>
            </form>
            {list.emails.length === 0 ? (
              <Empty text={tr('allow.empty')} />
            ) : (
              <ul className="plain">
                {list.emails.map((address) => (
                  <li key={address} className="row">
                    <span dir="ltr">{address}</span>
                    <button type="button" className="bordered" disabled={action.busy} onClick={() => void action.run(() => http.do('POST', '/v1/admin/allowlist/remove', { email: address }))}>
                      {tr('allow.remove')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Loaded>
    </section>
  );
}

export function JobsScreen(): ReactElement {
  const { http, lang, tr } = useConsole();
  const [offset, setOffset] = useState(0);
  const [cap, setCap] = useState('');
  const usage = useLoad(() => http.get('/v1/admin/usage', Usage), 'usage');
  const jobs = useLoad(() => http.get('/v1/admin/jobs', JobPage, { limit: LIMIT, offset }), `jobs:${String(offset)}`);
  const action = useAction(usage.reload);
  const dollars = /^\d{1,7}(\.\d{1,6})?$/u.test(cap.trim());
  return (
    <section aria-labelledby="h">
      <div className="page-head">
        <h1 id="h">{tr('jobs.title')}</h1>
      </div>
      <Loaded loader={usage}>
        {(u) => (
          <div className="card">
            <p>
              {tr('jobs.today')}: <strong>{money(u.todayMicroUsd)}</strong>
            </p>
            <p>
              {tr('jobs.cap')}: <strong>{u.dailyLimitMicroUsd === null || u.dailyLimitMicroUsd === undefined ? tr('jobs.cap.default') : money(u.dailyLimitMicroUsd)}</strong>
            </p>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                // Dollars to micro-dollars as digits only, so no float ever touches the amount.
                const [whole = '0', fraction = ''] = cap.trim().split('.');
                const micro = `${whole}${fraction.padEnd(6, '0')}`.replace(/^0+(?=\d)/u, '');
                void action.run(() => http.do('PUT', '/v1/admin/cap', { limitMicroUsd: micro }));
              }}
            >
              <Field label={tr('jobs.cap')} value={cap} onChange={setCap} dir="ltr" />
              <button type="submit" className="primary" disabled={action.busy || !dollars}>
                {tr('jobs.cap.save')}
              </button>
            </form>
            <ErrorLine text={action.error} />
            {u.topAccounts.length === 0 ? null : (
              <>
                <h2>{tr('jobs.top')}</h2>
                <ul className="plain">
                  {u.topAccounts.map((a) => (
                    <li key={a.accountId}>
                      <code dir="ltr">{a.accountId}</code> {money(a.microUsd)}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </Loaded>
      <Loaded loader={jobs}>
        {(page) =>
          page.items.length === 0 ? (
            <Empty text={tr('state.empty')} />
          ) : (
            <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{tr('jobs.store')}</th>
                      <th>{tr('jobs.kind')}</th>
                      <th>{tr('jobs.state')}</th>
                      <th>{tr('jobs.cost')}</th>
                      <th>{tr('stores.created')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((j) => (
                      <tr key={`${j.storeId}:${j.id}`}>
                        <td>{j.storeName}</td>
                        <td>{j.kind}</td>
                        <td>
                          {j.state}
                          {j.failureReason === null || j.failureReason === undefined ? null : <small> {j.failureReason}</small>}
                        </td>
                        <td dir="ltr">{money(j.costMicroUsd)}</td>
                        <td>{when(j.createdAt, lang)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager offset={offset} limit={LIMIT} total={page.total} onChange={setOffset} />
            </>
          )
        }
      </Loaded>
    </section>
  );
}

export function AuditScreen(): ReactElement {
  const { http, lang, tr } = useConsole();
  const [typed, setTyped] = useState('');
  const [action, setAction] = useState('');
  const [offset, setOffset] = useState(0);
  const loader = useLoad(() => http.get('/v1/admin/audit', AuditPage, { action, limit: LIMIT, offset }), `audit:${action}:${String(offset)}`);
  return (
    <section aria-labelledby="h">
      <div className="page-head">
        <h1 id="h">{tr('audit.title')}</h1>
      </div>
      <form
        className="row"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setOffset(0);
          setAction(typed);
        }}
      >
        <input type="search" aria-label={tr('audit.filter')} placeholder={tr('audit.filter')} value={typed} dir="ltr" onChange={(e) => setTyped(e.target.value)} />
        <button type="submit" className="primary">
          {tr('search')}
        </button>
      </form>
      <Loaded loader={loader}>
        {(page) =>
          page.items.length === 0 ? (
            <Empty text={tr('state.empty')} />
          ) : (
            <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{tr('audit.when')}</th>
                      <th>{tr('audit.action')}</th>
                      <th>{tr('audit.actor')}</th>
                      <th>{tr('stores.title')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((row) => (
                      <tr key={`${row.source}:${row.id}`}>
                        <td>{when(row.createdAt, lang)}</td>
                        <td>
                          <span dir="ltr">{row.action}</span>
                          {row.outcome === null || row.outcome === undefined ? null : <small> {named(lang, 'outcome.', row.outcome)}</small>}
                        </td>
                        <td>{row.actorKind === null || row.actorKind === undefined ? '' : named(lang, 'actor.', row.actorKind)}</td>
                        <td dir="ltr">{row.storeId === null || row.storeId === undefined ? '' : <a href={`#/stores/${row.storeId}`}>{row.storeId.slice(0, 8)}</a>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager offset={offset} limit={LIMIT} total={page.total} onChange={setOffset} />
            </>
          )
        }
      </Loaded>
    </section>
  );
}

export function HealthScreen(): ReactElement {
  const { http, lang, tr } = useConsole();
  const loader = useLoad(() => http.get('/v1/admin/health', Health), 'health');
  return (
    <section aria-labelledby="h">
      <div className="page-head">
        <h1 id="h">{tr('health.title')}</h1>
        <button type="button" className="bordered" onClick={loader.reload}>
          {tr('state.retry')}
        </button>
      </div>
      <Loaded loader={loader}>
        {(h) => (
          <div className="card">
            <dl className="facts">
              <dt>{tr('health.db')}</dt>
              <dd>{h.database === 'ok' ? tr('health.db.ok') : h.database}</dd>
              <dt>{tr('health.outbox')}</dt>
              <dd>{h.outbox.pending}</dd>
              <dt>{tr('health.dead')}</dt>
              <dd>{h.outbox.dead}</dd>
              <dt>{tr('health.oldest')}</dt>
              <dd>{h.outbox.oldestPendingSeconds}</dd>
              <dt>{tr('health.queued')}</dt>
              <dd>{h.jobs.queued}</dd>
              <dt>{tr('health.running')}</dt>
              <dd>{h.jobs.running}</dd>
              <dt>{tr('health.failed')}</dt>
              <dd>{h.jobs.failedLastDay}</dd>
              <dt>{tr('health.requests')}</dt>
              <dd>{h.requests.pending}</dd>
              <dt>{tr('health.buildSuccess')}</dt>
              <dd>{h.buildSuccess.ratePermille === undefined || h.buildSuccess.ratePermille === null ? tr('health.buildSuccess.none') : `${String(Math.floor(h.buildSuccess.ratePermille / 10))}.${String(h.buildSuccess.ratePermille % 10)}% (${String(h.buildSuccess.sample)})${h.buildSuccess.firing ? ` - ${tr('health.buildSuccess.alert')}` : ''}`}</dd>
            </dl>
            <p className="hint">{tr('health.checked', { time: when(h.checkedAt, lang) })}</p>
          </div>
        )}
      </Loaded>
    </section>
  );
}
