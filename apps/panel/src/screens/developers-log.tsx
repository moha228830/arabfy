// The latest deliveries of one address (spec 18.12): what was sent, how it went, and sending one again.
import type { ReactElement } from 'react';
import type { Delivery, Endpoint } from '../api/developers-api.ts';
import { named } from '../lib/i18n.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

function Row({ delivery, endpoint, reload }: { readonly delivery: Delivery; readonly endpoint: Endpoint; readonly reload: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const day = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'medium' });
  async function resend(): Promise<void> {
    if ((await action.run(() => api.developers.resend(store.id, endpoint.id, delivery.id))) === undefined) return;
    notify(tr('dev.log.resent'));
    reload();
  }
  return (
    <tr>
      <td lang="en" dir="ltr">{delivery.topic}</td>
      <td>{named(lang, 'dev.status.', delivery.status)}</td>
      <td>{delivery.attempts}</td>
      <td dir="ltr">{delivery.responseStatus ?? delivery.errorCode ?? '-'}</td>
      <td>{delivery.lastAttemptAt === null ? '-' : day.format(new Date(delivery.lastAttemptAt))}</td>
      <td>
        <button type="button" className="bordered" disabled={action.busy || !endpoint.enabled} onClick={() => void resend()}>
          {tr('dev.log.resend')}
        </button>
        <ErrorNotice error={action.error} />
      </td>
    </tr>
  );
}

export function DeliveryLog({ endpoint, version }: { readonly endpoint: Endpoint; readonly version: number }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.developers.deliveries(store.id, endpoint.id), `deliveries:${endpoint.id}:${version}`);
  return (
    <div>
      <button type="button" className="bordered" onClick={loader.reload}>
        {tr('dev.hooks.log.refresh')}
      </button>
      <Loaded loader={loader}>
        {({ deliveries }) =>
          deliveries.length === 0 ? (
            <p className="hint">{tr('dev.hooks.log.empty')}</p>
          ) : (
            <div className="table-wrap">
              <table aria-label={tr('dev.hooks.log')}>
                <thead>
                  <tr>
                    {(['dev.log.topic', 'dev.log.status', 'dev.log.attempts', 'dev.log.code', 'dev.log.time', 'dev.col.actions'] as const).map((column) => (
                      <th key={column} scope="col">
                        {tr(column)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((delivery) => (
                    <Row key={delivery.id} delivery={delivery} endpoint={endpoint} reload={loader.reload} />
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
    </div>
  );
}
