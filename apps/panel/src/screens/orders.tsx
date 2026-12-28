// The list of orders (spec 10.5): the newest first, filtered by the status of the order and of its payment, by the
// late ones, by a phone number, by a customer's name and by a range of days, paged by the cursor the server hands
// back (never by a count of rows); and the second view, the cash still to collect.
// Each order shows its three statuses (the machines of spec 10.3) and a mark when it has waited too long.
import { useState, type ReactElement } from 'react';
import type { OrderSummary } from '../api/sales-schemas.ts';
import { formatMinor } from '../lib/money.ts';
import { hashOf, type OrderPreset } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField } from '../ui/fields.tsx';
import { Empty, Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { canOpen } from '../lib/access.ts';
import { CONFIRMATION_FILTERS, ConfirmationList } from './confirmation.tsx';
import { Pills } from './order-parts.tsx';

const PAGE = 50;
const DAY_MS = 86_400_000;
/** The hour after which an order waiting for confirmation is late: the last reminder (spec 14). The server holds the same number. */
const LATE_HOURS = 12;
const ORDER_STATUSES = ['pending_confirmation', 'confirmed', 'completed', 'rejected', 'expired', 'cancelled', 'returned'] as const;
const PAYMENT_STATUSES = ['pending', 'collected', 'voided', 'refunded'] as const;

function Tabs({ current }: { readonly current: 'all' | 'collect' }): ReactElement {
  const { tr } = usePanel();
  const store = useStore();
  return (
    <nav className="row tabs" aria-label={tr('orders.tabs')}>
      <a className="btn bordered" href={hashOf({ screen: 'orders', storeId: store.id })} {...(current === 'all' ? { 'aria-current': 'page' as const } : {})}>
        {tr('orders.tab.all')}
      </a>
      <a className="btn bordered" href={hashOf({ screen: 'to-collect', storeId: store.id })} {...(current === 'collect' ? { 'aria-current': 'page' as const } : {})}>
        {tr('orders.tab.collect')}
      </a>
    </nav>
  );
}

export function OrdersTable({ storeId, orders }: { readonly storeId: string; readonly orders: readonly OrderSummary[] }): ReactElement {
  const { tr, lang } = usePanel();
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' });
  return (
    <div className="table-wrap">
      <table aria-label={tr('orders.table')}>
        <thead>
          <tr>
            <th scope="col">{tr('orders.col.number')}</th>
            <th scope="col">{tr('orders.col.customer')}</th>
            <th scope="col">{tr('orders.col.status')}</th>
            <th scope="col">{tr('orders.col.total')}</th>
            <th scope="col">{tr('orders.col.items')}</th>
            <th scope="col">{tr('orders.col.date')}</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id}>
              <td>
                <a href={hashOf({ screen: 'order', storeId, orderId: order.id })}>#{order.number}</a>
                {order.overdue ? <span className="pill warn">{tr('orders.overdue')}</span> : null}
              </td>
              <td>
                <div>{order.customerName}</div>
                <div className="hint" dir="ltr">
                  {order.phone}
                </div>
              </td>
              <td>
                <Pills status={order.status} fulfilment={order.fulfilmentStatus} payment={order.paymentStatus} />
              </td>
              <td dir="ltr">{formatMinor(order.totalMinor, order.currency, lang)}</td>
              <td>{order.itemCount}</td>
              <td>{date.format(new Date(order.createdAt))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What a card of the home opens the list showing: the filters it starts with. */
function startOf(preset: OrderPreset | undefined): { readonly status: string; readonly payment: string; readonly late: boolean } {
  return { status: preset === 'pending' ? 'pending_confirmation' : '', payment: preset === 'collected' ? 'collected' : '', late: preset === 'late' };
}

/** The start of a day typed in the date field, as the instant it begins in the merchant's own clock. */
const dayStart = (day: string): Date => new Date(`${day}T00:00:00`);

/** The range of days as the instants the server filters on: from the start of the first day to the start of the day after the last. */
function rangeOf(from: string, to: string): { readonly createdFrom?: string; readonly createdBefore?: string } {
  const first = from === '' ? undefined : dayStart(from);
  const last = to === '' ? undefined : dayStart(to);
  return {
    ...(first === undefined || Number.isNaN(first.getTime()) ? {} : { createdFrom: first.toISOString() }),
    ...(last === undefined || Number.isNaN(last.getTime()) ? {} : { createdBefore: new Date(last.getTime() + DAY_MS).toISOString() }),
  };
}

export function OrdersScreen({ preset }: { readonly preset?: OrderPreset | undefined }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const start = startOf(preset);
  const [status, setStatus] = useState(start.status);
  const [payment, setPayment] = useState(start.payment);
  const [lateConfirm, setLateConfirm] = useState(start.late);
  const [overdue, setOverdue] = useState(false);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // The cursors of the pages already passed: the last one is the page in view, and going back drops it.
  const [trail, setTrail] = useState<readonly string[]>([]);
  const after = trail.at(-1);
  const [confirmation, setConfirmation] = useState<string>('');
  // The filter appears only where the store asks its customers: elsewhere the screen is as it was.
  const confirms = useLoad(async () => canOpen(store, 'tracking') && (await api.marketing.confirmationSettings(store.id)).mode !== 'off', store.id);
  const filtered = status !== '' || payment !== '' || overdue || lateConfirm || phone.trim() !== '' || name.trim() !== '' || from !== '' || to !== '';
  const reset = (change: () => void): void => {
    change();
    setTrail([]);
  };

  const shown = useLoad(
    () =>
      api.orders.list(store.id, {
        ...(status === '' ? {} : { status }),
        ...(payment === '' ? {} : { paymentStatus: payment }),
        ...(phone.trim() === '' ? {} : { phone: phone.trim() }),
        ...(name.trim() === '' ? {} : { name: name.trim() }),
        ...rangeOf(from, to),
        ...(overdue ? { overdue: true } : {}),
        ...(lateConfirm ? { lateConfirm: true } : {}),
        ...(after === undefined ? {} : { after }),
        limit: PAGE,
      }),
    `${store.id}|${status}|${payment}|${String(overdue)}|${String(lateConfirm)}|${phone.trim()}|${name.trim()}|${from}|${to}|${trail.join(',')}`,
  );

  return (
    <>
      <PageHead title={tr('orders.title')} />
      <Tabs current="all" />
      <div className="row filters">
        <div className="field">
          <label htmlFor="order-status">{tr('orders.filter.status')}</label>
          <select id="order-status" value={status} onChange={(event) => reset(() => setStatus(event.target.value))}>
            <option value="">{tr('orders.filter.all')}</option>
            {ORDER_STATUSES.map((value) => (
              <option key={value} value={value}>
                {tr(`ostatus.${value}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="order-payment">{tr('orders.filter.payment')}</label>
          <select id="order-payment" value={payment} onChange={(event) => reset(() => setPayment(event.target.value))}>
            <option value="">{tr('orders.filter.all')}</option>
            {PAYMENT_STATUSES.map((value) => (
              <option key={value} value={value}>
                {tr(`pstatus.${value}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="order-name">{tr('orders.filter.name')}</label>
          <input id="order-name" type="search" value={name} onChange={(event) => reset(() => setName(event.target.value))} />
        </div>
        <div className="field">
          <label htmlFor="order-phone">{tr('orders.filter.phone')}</label>
          <input id="order-phone" type="search" dir="ltr" inputMode="tel" value={phone} onChange={(event) => reset(() => setPhone(event.target.value))} />
        </div>
        <div className="field">
          <label htmlFor="order-from">{tr('orders.filter.from')}</label>
          <input id="order-from" type="date" dir="ltr" value={from} max={to === '' ? undefined : to} onChange={(event) => reset(() => setFrom(event.target.value))} />
        </div>
        <div className="field">
          <label htmlFor="order-to">{tr('orders.filter.to')}</label>
          <input id="order-to" type="date" dir="ltr" value={to} min={from === '' ? undefined : from} onChange={(event) => reset(() => setTo(event.target.value))} />
        </div>
        {confirms.load.state === 'ready' && confirms.load.data ? (
          <div className="field">
            <label htmlFor="order-confirmation">{tr('codc.filter')}</label>
            <select id="order-confirmation" value={confirmation} onChange={(event) => setConfirmation(event.target.value)}>
              <option value="">{tr('codc.filter.none')}</option>
              {CONFIRMATION_FILTERS.map((value) => (
                <option key={value} value={value}>
                  {tr(`codc.state.${value}`)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <CheckField label={tr('orders.filter.overdue')} checked={overdue} onChange={(checked) => reset(() => setOverdue(checked))} />
        <CheckField label={tr('orders.filter.late', { hours: LATE_HOURS })} checked={lateConfirm} onChange={(checked) => reset(() => setLateConfirm(checked))} />
      </div>
      {confirmation === '' ? null : <ConfirmationList key={confirmation} state={confirmation} />}
      {confirmation !== '' ? null : (
      <Loaded loader={shown}>
        {(page) =>
          page.items.length === 0 && trail.length === 0 ? (
            filtered ? (
              <Empty title={tr('orders.noresults')} />
            ) : (
              <Empty title={tr('orders.empty')} hint={tr('orders.empty.hint')} />
            )
          ) : (
            <>
              <OrdersTable storeId={store.id} orders={page.items} />
              <nav className="row" aria-label={tr('orders.pager')}>
                <button type="button" className="bordered" disabled={trail.length === 0} onClick={() => setTrail((was) => was.slice(0, -1))}>
                  {tr('page.prev')}
                </button>
                <span role="status" aria-live="polite">
                  {tr('orders.page', { page: trail.length + 1 })}
                </span>
                <button type="button" className="bordered" disabled={page.next === undefined} onClick={() => setTrail((was) => (page.next === undefined ? was : [...was, page.next]))}>
                  {tr('page.next')}
                </button>
              </nav>
            </>
          )
        }
      </Loaded>
      )}
    </>
  );
}

/** The cash on the orders that are out for delivery, with the server's own total. */
export function CollectScreen(): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const due = useLoad(() => api.orders.toCollect(store.id), store.id);
  return (
    <>
      <PageHead title={tr('collect.title')} />
      <Tabs current="collect" />
      <Loaded loader={due}>
        {(list) =>
          list.orders.length === 0 ? (
            <Empty title={tr('collect.empty')} hint={tr('collect.hint')} />
          ) : (
            <>
              <p className="notice">
                <strong dir="ltr">{tr('collect.total', { total: list.currency === null ? list.totalDueMinor : formatMinor(list.totalDueMinor, list.currency, lang) })}</strong>
              </p>
              <p className="hint">{tr('collect.hint')}</p>
              <div className="table-wrap">
                <table aria-label={tr('collect.table')}>
                  <thead>
                    <tr>
                      <th scope="col">{tr('orders.col.number')}</th>
                      <th scope="col">{tr('orders.col.customer')}</th>
                      <th scope="col">{tr('collect.col.due')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.orders.map((order) => (
                      <tr key={order.id}>
                        <td>
                          <a href={hashOf({ screen: 'order', storeId: store.id, orderId: order.id })}>#{order.number}</a>
                        </td>
                        <td>
                          <div>{order.customerName}</div>
                          <div className="hint" dir="ltr">
                            {order.phone}
                          </div>
                        </td>
                        <td dir="ltr">{formatMinor(order.dueMinor, order.currency, lang)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )
        }
      </Loaded>
    </>
  );
}
