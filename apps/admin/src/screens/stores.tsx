// The stores: search and filter, then one store with the moves an admin makes (approve, suspend with a
// reason, reinstate) and the entry into it (a reason and a fresh code; the panel opens read only).
import { useState, type ReactElement } from 'react';
import { Entered, StoreDetail, StorePage, Summary } from '../schemas.ts';
import { named, useConsole } from '../i18n.ts';
import { PlanCard } from './plan.tsx';
import { Empty, ErrorLine, Field, Loaded, Pager, StatusPill, useAction, useLoad, when } from '../ui.tsx';

const LIMIT = 25;
const STATUSES = ['pending_review', 'active', 'suspended', 'closed', 'deleted'] as const;

export function StoresScreen(): ReactElement {
  const { http, lang, tr } = useConsole();
  const [q, setQ] = useState('');
  const [typed, setTyped] = useState('');
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  const loader = useLoad(() => http.get('/v1/admin/stores', StorePage, { q, status, limit: LIMIT, offset }), `stores:${q}:${status}:${String(offset)}`);
  return (
    <section aria-labelledby="h">
      <div className="page-head">
        <h1 id="h">{tr('stores.title')}</h1>
      </div>
      <form
        className="row"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setOffset(0);
          setQ(typed);
        }}
      >
        <input type="search" aria-label={tr('search')} placeholder={tr('search.placeholder')} value={typed} onChange={(e) => setTyped(e.target.value)} />
        <select
          aria-label={tr('filter.all')}
          value={status}
          onChange={(e) => {
            setOffset(0);
            setStatus(e.target.value);
          }}
        >
          <option value="">{tr('filter.all')}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {named(lang, 'status.', s)}
            </option>
          ))}
        </select>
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
                      <th>{tr('stores.title')}</th>
                      <th>{tr('stores.owner')}</th>
                      <th>{tr('jobs.state')}</th>
                      <th>{tr('stores.created')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((s) => (
                      <tr key={s.id}>
                        <td>
                          {s.name} <small dir="ltr">{s.subdomain}</small>
                        </td>
                        <td dir="ltr">{s.ownerEmail ?? ''}</td>
                        <td>
                          <StatusPill status={s.status} />
                        </td>
                        <td>{when(s.createdAt, lang)}</td>
                        <td>
                          <a className="btn bordered" href={`#/stores/${s.id}`}>
                            {tr('stores.open')}
                          </a>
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

export function StoreScreen({ storeId }: { readonly storeId: string }): ReactElement {
  const { http, lang, tr } = useConsole();
  const loader = useLoad(() => http.get(`/v1/admin/stores/${encodeURIComponent(storeId)}`, StoreDetail), `store:${storeId}`);
  return (
    <section aria-labelledby="h">
      <a href="#/stores">{tr('store.back')}</a>
      <Loaded loader={loader}>
        {(s) => (
          <>
            <div className="page-head">
              <h1 id="h">{s.name}</h1>
              <StatusPill status={s.status} />
            </div>
            <div className="card">
              <dl className="facts">
                <dt>{tr('stores.owner')}</dt>
                <dd dir="ltr">{s.ownerEmail ?? ''}</dd>
                <dt>{tr('store.ownerConfirmed')}</dt>
                <dd>{s.ownerEmailConfirmed ? tr('store.yes') : tr('store.no')}</dd>
                <dt>{tr('store.members')}</dt>
                <dd>{s.members}</dd>
                <dt>{tr('store.jobs')}</dt>
                <dd>{s.jobs}</dd>
                <dt>{tr('stores.created')}</dt>
                <dd>{when(s.createdAt, lang)}</dd>
                {s.suspensionReason === null || s.suspensionReason === undefined ? null : (
                  <>
                    <dt>{tr('store.reason')}</dt>
                    <dd>{s.suspensionReason}</dd>
                  </>
                )}
              </dl>
              <p>
                <a href={`#/audit/${s.id}`}>{tr('store.audit')}</a>
              </p>
            </div>
            <Moves detail={s} onChanged={loader.reload} />
            {s.status === 'deleted' ? null : <PlanCard storeId={s.id} />}
            {s.status === 'active' || s.status === 'pending_review' || s.status === 'suspended' ? <Enter storeId={s.id} /> : null}
          </>
        )}
      </Loaded>
    </section>
  );
}

function Moves({ detail, onChanged }: { readonly detail: StoreDetail; readonly onChanged: () => void }): ReactElement | null {
  const { http, tr } = useConsole();
  const [reason, setReason] = useState('');
  const action = useAction(onChanged);
  const base = `/v1/admin/stores/${encodeURIComponent(detail.id)}`;
  if (detail.status === 'pending_review') {
    return (
      <div className="card">
        <ErrorLine text={action.error} />
        <button type="button" className="primary" disabled={action.busy} onClick={() => void action.run(() => http.send('POST', `${base}/approve`, {}, Summary))}>
          {tr('store.approve')}
        </button>
      </div>
    );
  }
  if (detail.status === 'suspended') {
    return (
      <div className="card">
        <ErrorLine text={action.error} />
        <button type="button" className="primary" disabled={action.busy} onClick={() => void action.run(() => http.send('POST', `${base}/reinstate`, {}, Summary))}>
          {tr('store.reinstate')}
        </button>
      </div>
    );
  }
  if (detail.status !== 'active') return null;
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          await http.send('POST', `${base}/suspend`, { reason }, Summary);
          setReason('');
        });
      }}
    >
      <Field label={tr('store.suspend.reason')} value={reason} onChange={setReason} multiline required />
      <ErrorLine text={action.error} />
      <button type="submit" className="bordered danger" disabled={action.busy || reason.trim().length < 3}>
        {tr('store.suspend')}
      </button>
    </form>
  );
}

function Enter({ storeId }: { readonly storeId: string }): ReactElement {
  const { http, tr } = useConsole();
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const action = useAction();
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          const entry = await http.send('POST', `/v1/admin/stores/${encodeURIComponent(storeId)}/enter`, { reason, code: code.trim() }, Entered);
          // The token goes in the fragment: never sent to a server, never in a log.
          globalThis.open(`${globalThis.location.protocol}//${globalThis.location.host.replace(/^admin\./u, '')}/panel/#imp=${entry.token}`, '_blank', 'noopener');
          setCode('');
        });
      }}
    >
      <h2>{tr('store.enter')}</h2>
      <p className="hint">{tr('store.enter.hint')}</p>
      <Field label={tr('store.enter.reason')} value={reason} onChange={setReason} multiline required />
      <Field label={tr('store.enter.code')} value={code} onChange={setCode} dir="ltr" required />
      <ErrorLine text={action.error} />
      <button type="submit" className="primary" disabled={action.busy || reason.trim().length < 5 || code.trim().length < 6}>
        {tr('store.enter.go')}
      </button>
    </form>
  );
}
