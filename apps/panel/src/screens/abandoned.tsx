// The abandoned carts (spec 18.6): carts whose owner left a phone or an e-mail and did not order within the hour, with
// what is in each, what it is worth and the link that gives the shopper the same cart back. The merchant sends the
// link themselves; nothing is sent from here. What the links brought back is counted above the list.
import { useState, type ReactElement } from 'react';
import type { AbandonedCart } from '../api/customers-api.ts';
import { pick } from '../lib/i18n.ts';
import { formatMinor } from '../lib/money.ts';
import { cursorPages } from '../lib/paging.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { dayText } from './customers.tsx';

const PAGE = 50;

export function AbandonedScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const [pages, setPages] = useState(1);
  // The store's own address is read with the general settings; without it the link shows as the path the store answers on.
  const profile = useLoad(() => api.profile.get(store.id).then((p) => p.address, () => ''), `profile|${store.id}`);
  const origin = profile.load.state === 'ready' ? profile.load.data : '';
  const list = useLoad(
    async () => {
      let summary = { abandoned: 0, recovered: 0, recoveredOrders: 0 };
      const joined = await cursorPages(pages, async (cursor) => {
        const page = await api.abandoned.list(store.id, { limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
        summary = page.summary;
        return page;
      });
      return { ...joined, summary };
    },
    `${store.id}|${String(pages)}`,
  );
  return (
    <>
      <PageHead title={tr('abandoned.title')} />
      <p className="hint">{tr('abandoned.hint')}</p>
      <Loaded loader={list}>
        {(data) => (
          <>
            <dl className="facts" aria-label={tr('abandoned.summary')}>
              <Stat label={tr('abandoned.sum.abandoned')} value={data.summary.abandoned} />
              <Stat label={tr('abandoned.sum.recovered')} value={data.summary.recovered} />
              <Stat label={tr('abandoned.sum.orders')} value={data.summary.recoveredOrders} />
            </dl>
            {data.items.length === 0 ? <Empty title={tr('abandoned.empty')} /> : <CartTable carts={data.items} origin={origin} />}
            {data.more ? (
              <button type="button" className="bordered" onClick={() => setPages((n) => n + 1)}>
                {tr('abandoned.more')}
              </button>
            ) : null}
          </>
        )}
      </Loaded>
    </>
  );
}

function Stat({ label, value }: { readonly label: string; readonly value: number }): ReactElement {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

/** The recovery link: on the store's address when it is known, else the path alone. */
function linkOf(origin: string, path: string): string {
  try {
    return origin === '' ? path : new URL(path, origin).href;
  } catch {
    return path;
  }
}

function CartTable({ carts, origin }: { readonly carts: readonly AbandonedCart[]; readonly origin: string }): ReactElement {
  const { lang, tr } = usePanel();
  const store = useStore();
  return (
    <div className="table-wrap">
      <table aria-label={tr('abandoned.table')}>
        <thead>
          <tr>
            <th scope="col">{tr('abandoned.col.contact')}</th>
            <th scope="col">{tr('abandoned.col.items')}</th>
            <th scope="col">{tr('abandoned.col.value')}</th>
            <th scope="col">{tr('abandoned.col.since')}</th>
            <th scope="col">{tr('abandoned.col.state')}</th>
            <th scope="col">{tr('abandoned.col.link')}</th>
          </tr>
        </thead>
        <tbody>
          {carts.map((cart) => (
            <tr key={cart.id}>
              <td dir="ltr">{[cart.phone, cart.email].filter((part) => part !== null && part !== '').join(' · ')}</td>
              <td>
                <ul className="plain">
                  {cart.lines.map((line) => (
                    <li key={line.variantId}>{tr('abandoned.line', { title: pick(lang, line.titleAr, line.titleEn), quantity: line.quantity })}</li>
                  ))}
                </ul>
              </td>
              <td>{formatMinor(cart.valueMinor, cart.currency, lang)}</td>
              <td>{dayText(lang, cart.abandonedAt)}</td>
              <td>
                {cart.recoveredOrderId !== null ? (
                  <a href={hashOf({ screen: 'order', storeId: store.id, orderId: cart.recoveredOrderId })}>{tr('abandoned.state.ordered')}</a>
                ) : cart.recoveredAt !== null ? (
                  tr('abandoned.state.opened')
                ) : (
                  tr('abandoned.state.waiting')
                )}
              </td>
              <td>
                <RecoveryLink href={linkOf(origin, cart.recoveryPath)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RecoveryLink({ href }: { readonly href: string }): ReactElement {
  const { tr, notify } = usePanel();
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(href);
      notify(tr('abandoned.copied'));
    } catch {
      // The clipboard may be refused (an insecure page); the link stays in the field to select by hand.
    }
  }
  return (
    <div className="row">
      <input readOnly dir="ltr" value={href} aria-label={tr('abandoned.link.label')} onFocus={(event) => event.currentTarget.select()} />
      <button type="button" className="bordered" onClick={() => void copy()}>
        {tr('abandoned.copy')}
      </button>
    </div>
  );
}
