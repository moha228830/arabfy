// The audit log in plain words (spec 13.5): each line a sentence from the catalogue, the store's name linked to
// its page, who did it and when. Filtered by store (its page's link, or a part of its name) and by action. The technical
// action and the status stay in a details row, closed until asked for.
import { useState, type ReactElement } from 'react';
import { actionLabel, AUDIT_ACTIONS, auditSentence } from '../audit-text.ts';
import { named, useConsole } from '../i18n.ts';
import { AuditPage, type AuditRow } from '../schemas.ts';
import { Empty, Loaded, Pager, useLoad, when } from '../ui.tsx';

const LIMIT = 25;

function Line({ row }: { readonly row: AuditRow }): ReactElement {
  const { lang, tr } = useConsole();
  const sentence = auditSentence(lang, { action: row.action, actorKind: row.actorKind, details: row.details ?? undefined }, row.storeName);
  const actor = row.actorKind === null || row.actorKind === undefined ? '' : named(lang, 'actor.', row.actorKind);
  const reason = row.details?.reason;
  return (
    <tr>
      <td>{when(row.createdAt, lang)}</td>
      <td>
        <div>
          {sentence.before}
          {sentence.linked && row.storeId !== null && row.storeId !== undefined ? <a href={`#/stores/${row.storeId}`}>{row.storeName}</a> : null}
          {sentence.after}
          {row.outcome === null || row.outcome === undefined || row.outcome === 'ok' ? null : <small> ({named(lang, 'outcome.', row.outcome)})</small>}
        </div>
        <details>
          <summary>{tr('audit.details')}</summary>
          <dl className="facts">
            <dt>{tr('audit.route')}</dt>
            <dd dir="ltr">{row.action}</dd>
            {typeof reason === 'string' ? (
              <>
                <dt>{tr('audit.reason')}</dt>
                <dd>{reason}</dd>
              </>
            ) : null}
            {typeof row.details?.status === 'number' ? (
              <>
                <dt>{tr('audit.status')}</dt>
                <dd dir="ltr">{row.details.status}</dd>
              </>
            ) : null}
          </dl>
        </details>
      </td>
      <td>
        <div>{actor}</div>
        {row.actorEmail === null || row.actorEmail === undefined ? null : (
          <small dir="ltr" className="audit-email" style={{ display: 'block' }}>
            {row.actorEmail}
          </small>
        )}
      </td>
    </tr>
  );
}

export function AuditScreen({ storeId }: { readonly storeId?: string | undefined }): ReactElement {
  const { http, lang, tr } = useConsole();
  const [typed, setTyped] = useState('');
  const [store, setStore] = useState('');
  const [action, setAction] = useState('');
  const [offset, setOffset] = useState(0);
  const loader = useLoad(
    () => http.get('/v1/admin/audit', AuditPage, { storeId, store, action, limit: LIMIT, offset }),
    `audit:${storeId ?? ''}:${store}:${action}:${String(offset)}`,
  );
  return (
    <section aria-labelledby="h">
      <div className="page-head">
        <h1 id="h">{tr('audit.title')}</h1>
        {storeId === undefined ? null : (
          <a className="btn bordered" href="#/audit">
            {tr('audit.clear')}
          </a>
        )}
      </div>
      <form
        className="row"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setOffset(0);
          setStore(typed);
        }}
      >
        {storeId === undefined ? <input type="search" aria-label={tr('audit.store')} placeholder={tr('audit.store.placeholder')} value={typed} onChange={(e) => setTyped(e.target.value)} /> : <span>{tr('audit.one')}</span>}
        <select
          aria-label={tr('audit.action')}
          value={action}
          onChange={(e) => {
            setOffset(0);
            setAction(e.target.value);
          }}
        >
          <option value="">{tr('audit.any')}</option>
          {AUDIT_ACTIONS.map((a) => (
            <option key={a} value={a}>
              {actionLabel(lang, a)}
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
                      <th>{tr('audit.when')}</th>
                      <th>{tr('audit.action')}</th>
                      <th>{tr('audit.actor')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((row) => (
                      <Line key={`${row.source}:${row.id}`} row={row} />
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
