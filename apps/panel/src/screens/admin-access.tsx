// The log the owner reads of every time the platform team entered the store (UI-9): when it began, why, when
// it ends or ended. It never names the admin: the owner is told that the platform came in, not who.
import type { ReactElement } from 'react';
import type { AccessEntry } from '../api/account-schemas.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';

const live = (entry: AccessEntry): boolean => (entry.endedAt === undefined || entry.endedAt === null) && new Date(entry.expiresAt).getTime() > Date.now();

export function AdminAccessScreen(): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.adminAccess.list(store.id), `access:${store.id}`);
  const stamp = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <>
      <PageHead title={tr('access.title')} />
      <p className="hint">{tr('access.hint')}</p>
      <Loaded loader={loader}>
        {({ entries }) =>
          entries.length === 0 ? (
            <Empty title={tr('access.empty')} />
          ) : (
            <div className="table-wrap">
              <table aria-label={tr('access.label')}>
                <thead>
                  <tr>
                    <th>{tr('access.when')}</th>
                    <th>{tr('access.until')}</th>
                    <th>{tr('access.reason')}</th>
                    <th>{tr('access.state')}</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <tr key={entry.id}>
                      <td>{stamp.format(new Date(entry.startedAt))}</td>
                      <td>{stamp.format(new Date(entry.endedAt ?? entry.expiresAt))}</td>
                      <td>{entry.reason}</td>
                      <td>
                        <span className={live(entry) ? 'pill warn' : 'pill'}>{live(entry) ? tr('access.live') : tr('access.ended')}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
    </>
  );
}
