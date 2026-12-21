// What visitors sent through the store's forms (spec 9.5): contact messages and newsletter sign-ups, newest
// first, with whether the notice mail went out. A message can be deleted for good.
import { useState, type ReactElement } from 'react';
import { named } from '../lib/i18n.ts';
import { firstPages } from '../lib/paging.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';


export function SubmissionsScreen(): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const [size, setSize] = useState(1);
  const list = useLoad(() => firstPages(size, (at, pageSize) => api.content.submissions(store.id, { page: at, pageSize })), `${store.id}|${String(size)}`);
  const action = useAction();
  const confirm = useConfirm();

  async function remove(id: string): Promise<void> {
    if (!(await confirm.ask(tr('submissions.delete.confirm')))) return;
    const done = await action.run(async () => { await api.content.deleteSubmission(store.id, id); return true; });
    if (done === undefined) return;
    notify(tr('submissions.deleted'));
    list.reload();
  }

  return (
    <>
      {confirm.dialog}
      <PageHead title={tr('submissions.title')} />
      <ErrorNotice error={action.error} />
      <Loaded loader={list}>
        {(page) =>
          page.items.length === 0 ? (
            <Empty title={tr('submissions.empty')} hint={tr('submissions.empty.hint')} />
          ) : (
            <>
              <div className="table-wrap">
                <table aria-label={tr('submissions.table')}>
                  <thead>
                    <tr>
                      <th scope="col">{tr('submissions.col.from')}</th>
                      <th scope="col">{tr('submissions.col.message')}</th>
                      <th scope="col">{tr('submissions.col.kind')}</th>
                      <th scope="col">{tr('submissions.col.mail')}</th>
                      <th scope="col">{tr('submissions.col.date')}</th>
                      <th scope="col" />
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <div>{item.name}</div>
                          <div dir="ltr">{item.email}</div>
                          {item.phone === '' ? null : <div dir="ltr">{item.phone}</div>}
                        </td>
                        <td>{item.message}</td>
                        <td>{named(lang, 'submissions.kind.', item.kind)}</td>
                        <td>{named(lang, 'submissions.mail.', item.mailStatus)}</td>
                        <td dir="ltr">{item.createdAt.slice(0, 10)}</td>
                        <td>
                          <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove(item.id)}>
                            {tr('submissions.delete')}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {page.items.length < page.total ? (
                <button type="button" className="bordered" onClick={() => setSize((n) => n + 1)}>
                  {tr('products.more')}
                </button>
              ) : null}
            </>
          )
        }
      </Loaded>
    </>
  );
}
