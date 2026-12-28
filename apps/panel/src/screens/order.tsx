// One order (spec 10.5): what was bought and what it came to (the server's totals), who and where, the actions
// the server allows now, the tools of the day (the WhatsApp link, the print sheet) and the history of every move.
import type { ReactElement } from 'react';
import type { HistoryEntry, OrderDetail, WhatsappLink } from '../api/sales-schemas.ts';
import { named } from '../lib/i18n.ts';
import type { Lang } from '../lib/lang.ts';
import { formatMinor } from '../lib/money.ts';
import { canOpen } from '../lib/access.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { ConfirmationCard } from './confirmation.tsx';
import { OrderActions } from './order-actions.tsx';
import { OrderCustomerCard } from './order-customer.tsx';
import { OrderPayments } from './order-payments.tsx';
import { OrderGiftCardsCard } from './order-gift-cards.tsx';
import { OrderReturns } from './order-returns.tsx';
import { OrderShipments, showsParcels } from './order-shipments.tsx';
import { Fact, LinesTable, Pills, ReturnOutcomeNote, Totals, deliveryText, methodName, statusWord, zoneText } from './order-parts.tsx';
import { OrderDocumentsCard } from './tax-documents.tsx';

export function OrderScreen({ orderId }: { readonly orderId: string }): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const loader = useLoad<OrderDetail>(() => api.orders.get(store.id, orderId), `${store.id}|${orderId}`);
  return <Loaded loader={loader}>{(order) => <Body order={order} onChanged={loader.set} />}</Loaded>;
}

function Body({ order, onChanged }: { readonly order: OrderDetail; readonly onChanged: (order: OrderDetail) => void }): ReactElement {
  const { tr } = usePanel();
  const store = useStore();
  return (
    <>
      <PageHead title={tr('order.title', { number: order.number })}>
        <Pills status={order.status} fulfilment={order.fulfilmentStatus} payment={order.paymentStatus} />
        {order.overdue ? <span className="pill warn">{tr('orders.overdue')}</span> : null}
        <a className="btn" href={hashOf({ screen: 'orders', storeId: store.id })}>
          {tr('order.back')}
        </a>
      </PageHead>
      <OrderActions key={`${order.id}|${String(order.version)}|${order.status}|${order.fulfilmentStatus}|${order.paymentStatus}`} order={order} role={store.role} onChanged={onChanged} />
      <OrderTools order={order} />
      {order.paymentMethod === 'cod' && canOpen(store, 'tracking') ? <ConfirmationCard orderId={order.id} version={`${String(order.version)}|${order.status}`} /> : null}
      <OrderFacts order={order} />
      {showsParcels(order) ? <OrderShipments key={`parcels|${order.id}|${String(order.version)}`} order={order} onChanged={onChanged} /> : null}
      {order.shipments.some((p) => p.status === 'delivered') ? <OrderReturns key={`returns|${order.id}`} order={order} onOrder={onChanged} /> : null}
      <OrderCustomerCard orderId={order.id} currency={order.currency} cashOnDelivery={order.paymentMethod === 'cod'} />
      <OrderPayments key={`${order.id}|${String(order.version)}`} order={order} />
      {canOpen(store, 'gift-cards') ? <OrderGiftCardsCard orderId={order.id} currency={order.currency} version={String(order.version)} /> : null}
      <History key={`${order.id}|${String(order.version)}|${order.status}`} orderId={order.id} />
    </>
  );
}

/** The link of the merchant's own WhatsApp, as the server made it: a plain link in a new tab that cannot reach the panel. */
export function WhatsappButton({ link }: { readonly link: WhatsappLink }): ReactElement {
  const { tr } = usePanel();
  return (
    <a className="btn bordered" href={link.url} target="_blank" rel="noopener noreferrer">
      {tr('order.whatsapp')}
    </a>
  );
}

function Whatsapp({ order }: { readonly order: OrderDetail }): ReactElement | null {
  const { api } = usePanel();
  const store = useStore();
  // A message that says "your order is confirmed" fits an order that is confirmed and not yet moving; any other state gets the update.
  const kind = order.status === 'confirmed' && order.fulfilmentStatus === 'unfulfilled' ? 'confirm' : 'update';
  const link = useLoad(() => api.orders.whatsapp(store.id, order.id, kind), `${store.id}|${order.id}|${kind}|${order.status}|${order.fulfilmentStatus}`);
  return link.load.state === 'ready' ? <WhatsappButton link={link.load.data} /> : null;
}

export function OrderTools({ order }: { readonly order: OrderDetail }): ReactElement {
  const { tr } = usePanel();
  const store = useStore();
  return (
    <div className="row tools" role="group" aria-label={tr('order.tools')}>
      <Whatsapp order={order} />
      <a className="btn bordered" href={hashOf({ screen: 'order-sheet', storeId: store.id, orderId: order.id })} target="_blank" rel="noopener noreferrer">
        {tr('order.print')}
      </a>
    </div>
  );
}

export function OrderFacts({ order }: { readonly order: OrderDetail }): ReactElement {
  const { tr, lang } = usePanel();
  const placed = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(order.createdAt));
  const address = [order.address.line1, order.address.line2].filter((line) => line !== '').join(' / ');
  return (
    <>
      {order.phoneReturns > 0 ? <p className="notice warn">{tr('order.returns.warn', { count: order.phoneReturns })}</p> : null}
      {order.overdue ? <p className="notice warn">{tr('order.overdue.note')}</p> : null}
      {order.correctionsClosed ? <p className="hint">{tr('order.corrections.closed')}</p> : null}
      <section className="card" aria-label={tr('order.summary')}>
        <h2>{tr('order.summary')}</h2>
        <dl className="facts">
          <Fact label={tr('order.placed')}>{placed}</Fact>
          {order.traffic === undefined ? null : <Fact label={tr('traffic.order.source')}>{sourceText(order.traffic, lang)}</Fact>}
          <Fact label={tr('order.method')}>{methodName(order, lang)}</Fact>
          <Fact label={tr('order.zone')}>{zoneText(order, lang)}</Fact>
          <Fact label={tr('shp.order.delivery')}>{deliveryText(order, lang)}</Fact>
          <Fact label={tr('order.attempts')}>{order.deliveryAttempts === 0 ? '' : String(order.deliveryAttempts)}</Fact>
          <Fact label={tr('order.courier')}>{[order.courier.name, order.courier.trackingNumber].filter((part) => part !== '').join(' · ')}</Fact>
        </dl>
        <ReturnOutcomeNote order={order} />
        {order.refund === null ? null : (
          <p>
            <strong dir="ltr">{tr('order.refunded', { amount: formatMinor(order.refund.amountMinor, order.currency, lang) })}</strong>
            {order.restocked ? ` · ${tr('order.restocked')}` : ''}
          </p>
        )}
      </section>
      <section className="card">
        <h2>{tr('order.lines')}</h2>
        <LinesTable order={order} />
        <Totals order={order} />
      </section>
      <OrderDocumentsCard orderId={order.id} taxed={order.tax !== undefined} version={String(order.version)} />
      <div className="grid">
        <section className="card" aria-label={tr('order.customer')}>
          <h2>{tr('order.customer')}</h2>
          <dl className="facts">
            <Fact label={tr('order.customer.name')}>{order.customer.name}</Fact>
            <Fact label={tr('order.customer.phone')} ltr>{order.customer.phone}</Fact>
            <Fact label={tr('order.customer.email')} ltr>{order.customer.email}</Fact>
          </dl>
        </section>
        <section className="card" aria-label={tr('order.address')}>
          <h2>{tr('order.address')}</h2>
          <dl className="facts">
            <Fact label={tr('order.address.city')}>{order.address.city}</Fact>
            <Fact label={tr('order.address.line')}>{address}</Fact>
            <Fact label={tr('order.address.notes')}>{order.address.notes}</Fact>
          </dl>
        </section>
      </div>
    </>
  );
}

/** The source in words, then the advertiser's own tags when the link carried any (isolated: they are the advertiser's text). */
function sourceText(traffic: NonNullable<OrderDetail['traffic']>, lang: Lang): string {
  const tags = [traffic.utmSource, traffic.utmMedium, traffic.utmCampaign].filter((tag) => tag !== '').join(' / ');
  return [named(lang, 'traffic.source.', traffic.source), tags === '' ? '' : `\u2068${tags}\u2069`].filter((part) => part !== '').join(' · ');
}

function History({ orderId }: { readonly orderId: string }): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const history = useLoad<readonly HistoryEntry[]>(() => api.orders.history(store.id, orderId), `${store.id}|${orderId}`);
  const when = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  return (
    <section className="card">
      <h2>{tr('order.history')}</h2>
      <Loaded loader={history}>
        {(entries) =>
          entries.length === 0 ? (
            <p className="hint">{tr('order.history.empty')}</p>
          ) : (
            <ol className="timeline" aria-label={tr('order.history')}>
              {entries.map((entry, index) => (
                <li key={`${entry.at}|${String(index)}`}>
                  <div>
                    <strong>{named(lang, 'oaction.', entry.action)}</strong> · {named(lang, 'order.machine.', entry.machine)}
                    {' · '}
                    {entry.from === null
                      ? statusWord(lang, machineOf(entry.machine), entry.to)
                      : tr('order.history.move', { from: statusWord(lang, machineOf(entry.machine), entry.from), to: statusWord(lang, machineOf(entry.machine), entry.to) })}
                  </div>
                  <div className="hint">
                    {when.format(new Date(entry.at))} · {named(lang, 'actor.', entry.actorKind)}
                  </div>
                  {entry.reason === '' ? null : <div>{entry.reason}</div>}
                </li>
              ))}
            </ol>
          )
        }
      </Loaded>
    </section>
  );
}

const machineOf = (machine: string): 'order' | 'fulfilment' | 'payment' => (machine === 'fulfilment' || machine === 'payment' ? machine : 'order');
