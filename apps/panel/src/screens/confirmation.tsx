// The customer's confirmation of a cash-on-delivery order (spec 18.16): the card on an order's page and the list the orders
// screen shows when it is filtered by the state. A store that never asked sees neither.
import { useState, type ReactElement } from 'react';
import { formatMinor } from '../lib/money.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export const CONFIRMATION_FILTERS = ['requested', 'delivered', 'confirmed', 'declined', 'no_reply', 'failed'] as const;

export function ConfirmationCard({ orderId, version }: { readonly orderId: string; readonly version: string }): ReactElement | null {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const loader = useLoad(() => api.marketing.confirmationOf(store.id, orderId), `${store.id}|${orderId}|${version}`);
  if (loader.load.state !== 'ready') return null;
  const { confirmation, canResend } = loader.load.data;
  if (confirmation === null && !canResend) return null;
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  const at = (value: string | null): string => (value === null ? '' : date.format(new Date(value)));
  const canWrite = store.role === 'owner' || store.scopes.includes('write_marketing');
  return (
    <section className="card" aria-label={tr('codc.card')}>
      <h2>{tr('codc.card')}</h2>
      {confirmation === null ? (
        <p>{tr('codc.never')}</p>
      ) : (
        <>
          <p>
            <span className="pill">{tr(`codc.state.${confirmation.state}`)}</span>
          </p>
          <dl className="facts">
            <dt>{tr('codc.asked')}</dt>
            <dd>{at(confirmation.requestedAt)}</dd>
            <dt>{tr('codc.arrived')}</dt>
            <dd>{at(confirmation.deliveredAt)}</dd>
            <dt>{tr('codc.answered')}</dt>
            <dd>{at(confirmation.confirmedAt ?? confirmation.declinedAt)}</dd>
          </dl>
        </>
      )}
      <ErrorNotice error={action.error} />
      {canResend && canWrite ? (
        <button
          type="button"
          className="bordered"
          disabled={action.busy}
          onClick={() => {
            void action.run(async () => {
              await api.marketing.resend(store.id, orderId);
              notify(tr('codc.resent'));
              loader.reload();
            });
          }}
        >
          {tr('codc.resend')}
        </button>
      ) : null}
    </section>
  );
}

export function ConfirmationList({ state }: { readonly state: string }): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const [trail, setTrail] = useState<readonly string[]>([]);
  const cursor = trail.at(-1);
  const loader = useLoad(() => api.marketing.confirmations(store.id, { state, ...(cursor === undefined ? {} : { cursor }) }), `${store.id}|${state}|${trail.join(',')}`);
  return (
    <Loaded loader={loader}>
      {(page) =>
        page.items.length === 0 && trail.length === 0 ? (
          <Empty title={tr('codc.empty')} />
        ) : (
          <>
            <div className="table-wrap">
              <table aria-label={tr('codc.table')}>
                <thead>
                  <tr>
                    <th scope="col">{tr('orders.col.number')}</th>
                    <th scope="col">{tr('codc.filter')}</th>
                    <th scope="col">{tr('orders.col.total')}</th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((item) => (
                    <tr key={item.orderId}>
                      <td>
                        <a href={hashOf({ screen: 'order', storeId: store.id, orderId: item.orderId })}>#{item.number}</a>
                      </td>
                      <td>{tr(`codc.state.${item.state}`)}</td>
                      <td dir="ltr">{formatMinor(item.totalMinor, item.currency, lang)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <nav className="row" aria-label={tr('orders.pager')}>
              <button type="button" className="bordered" disabled={trail.length === 0} onClick={() => setTrail((was) => was.slice(0, -1))}>
                {tr('page.prev')}
              </button>
              <button type="button" className="bordered" disabled={page.nextCursor === null} onClick={() => setTrail((was) => (page.nextCursor === null ? was : [...was, page.nextCursor]))}>
                {tr('page.next')}
              </button>
            </nav>
          </>
        )
      }
    </Loaded>
  );
}
