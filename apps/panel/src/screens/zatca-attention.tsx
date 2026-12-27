// What needs the merchant at ZATCA (spec 18.9): the documents it rejected, with its own words, and the ones still not sent a day after they
// were issued; the counts above them; and a switch to see every document. A rejected document keeps its place in the chain and is never sent again.
import { useState, type ReactElement } from 'react';
import type { Submission, SubmissionsPage } from '../api/einvoice-api.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const CLEARANCE = 'clearance_required';

function Said({ row }: { readonly row: Submission }): ReactElement {
  const { tr } = usePanel();
  const clearance = row.messages.some((m) => m.code === CLEARANCE) || row.httpStatus === 303;
  return (
    <>
      {clearance ? <p>{tr('zatca.attention.clearance')}</p> : null}
      <ul dir="ltr">
        {row.messages.map((m) => (
          <li key={`${m.code}-${m.message}`}>{`${m.code}: ${m.message}`}</li>
        ))}
      </ul>
    </>
  );
}

export function ZatcaAttention({ active }: { readonly active: boolean }): ReactElement | null {
  const { api, tr } = usePanel();
  const store = useStore();
  const [all, setAll] = useState(false);
  const [more, setMore] = useState<readonly Submission[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const counts = useLoad(() => api.einvoice.attention(store.id), `${store.id}:${String(active)}`);
  const first = useLoad<SubmissionsPage>(() => api.einvoice.submissions(store.id, all ? 'all' : 'attention'), `${store.id}:${String(all)}`);
  const action = useAction();
  async function showMore(next: string): Promise<void> {
    const page = await action.run(() => api.einvoice.submissions(store.id, all ? 'all' : 'attention', next));
    if (page === undefined) return;
    setMore((was) => [...was, ...page.items]);
    setCursor(page.nextCursor);
  }
  return (
    <section aria-labelledby="zatca-attention-title">
      <h3 id="zatca-attention-title">{tr('zatca.attention.title')}</h3>
      <p className="hint">{tr('zatca.attention.hint')}</p>
      <Loaded loader={counts}>{(c) => <p data-attention-counts>{tr('zatca.attention.counts', { rejected: c.rejected, overdue: c.overdue, pending: c.pending })}</p>}</Loaded>
      <button
        type="button"
        className="bordered"
        onClick={() => {
          setAll((was) => !was);
          setMore([]);
          setCursor(undefined);
        }}
      >
        {tr(all ? 'zatca.attention.only' : 'zatca.attention.all')}
      </button>
      <Loaded loader={first}>
        {(page) => {
          const items = [...page.items, ...more];
          const next = cursor === undefined ? page.nextCursor : cursor;
          if (items.length === 0) return <Empty title={tr('zatca.attention.empty')} />;
          return (
            <>
              <div className="table-wrap">
                <table aria-label={tr('zatca.attention.table')}>
                  <thead>
                    <tr>
                      <th scope="col">{tr('zatca.attention.number')}</th>
                      <th scope="col">{tr('zatca.attention.kind')}</th>
                      <th scope="col">{tr('zatca.attention.state')}</th>
                      <th scope="col">{tr('zatca.attention.what')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((row) => (
                      <tr key={row.id} data-submission-state={row.overdue ? 'overdue' : row.state}>
                        <td dir="ltr">{row.number}</td>
                        <td>{tr(row.kind === 'invoice' ? 'zatca.attention.kind.invoice' : 'zatca.attention.kind.credit_note')}</td>
                        <td>
                          {tr(row.overdue ? 'zatca.doc.overdue' : `zatca.doc.${row.state}`)}
                          {row.state === 'pending' ? <div className="hint">{tr('zatca.attention.tries', { count: row.attempts })}</div> : null}
                        </td>
                        <td>{row.state === 'rejected' || row.state === 'warnings' ? <Said row={row} /> : row.lastError}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ErrorNotice error={action.error} />
              {next === null ? null : (
                <button type="button" className="bordered" disabled={action.busy} onClick={() => void showMore(next)}>
                  {tr('zatca.attention.more')}
                </button>
              )}
            </>
          );
        }}
      </Loaded>
    </section>
  );
}
