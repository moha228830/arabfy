// The customer on an order's page (spec 18.6): who they are, how many orders and how much money, and for a
// cash-on-delivery order how risky it looks, with the reasons in plain words. The risk informs the merchant and
// nothing else: no button here changes the order. A staff member without the customers' scope sees no card at all.
import type { ReactElement } from 'react';
import type { OrderCustomer } from '../api/customers-api.ts';
import { named } from '../lib/i18n.ts';
import { formatMinor } from '../lib/money.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Fact } from './order-parts.tsx';
import { useLoad } from '../ui/use-load.ts';

const TONE: Readonly<Record<string, string>> = { neutral: '', low: 'live', medium: 'warn', high: 'fail' };

export function OrderCustomerCard({ orderId, currency, cashOnDelivery }: { readonly orderId: string; readonly currency: string; readonly cashOnDelivery: boolean }): ReactElement | null {
  const { api } = usePanel();
  const store = useStore();
  const loader = useLoad<OrderCustomer>(() => api.customers.ofOrder(store.id, orderId), `${store.id}|${orderId}`);
  if (loader.load.state !== 'ready') return null;
  return <Card data={loader.load.data} currency={currency} cashOnDelivery={cashOnDelivery} />;
}

function Card({ data, currency, cashOnDelivery }: { readonly data: OrderCustomer; readonly currency: string; readonly cashOnDelivery: boolean }): ReactElement {
  const { lang, tr } = usePanel();
  const store = useStore();
  const { customer, risk } = data;
  return (
    <section className="card" aria-label={tr('ordercustomer.title')}>
      <h2>{tr('ordercustomer.title')}</h2>
      {customer === null ? (
        <p className="hint">{tr('ordercustomer.none')}</p>
      ) : (
        <>
          <dl className="facts">
            <Fact label={tr('customer.phone')} ltr>
              {customer.erased ? '' : customer.phone}
            </Fact>
            <Fact label={tr('customer.orders')}>{String(customer.ordersCount)}</Fact>
            <Fact label={tr('customer.spent')}>{formatMinor(customer.spentMinor, currency, lang)}</Fact>
          </dl>
          <a className="btn bordered" href={hashOf({ screen: 'customer', storeId: store.id, customerId: customer.id })}>
            {tr('ordercustomer.open')}
          </a>
        </>
      )}
      {risk === null ? (
        cashOnDelivery ? null : <p className="hint">{tr('risk.not.cod')}</p>
      ) : (
        <div role="group" aria-label={tr('risk.title')}>
          <h3>{tr('risk.title')}</h3>
          <p>
            <span className={`pill ${TONE[risk.level] ?? ''}`.trim()}>{named(lang, 'risk.level.', risk.level)}</span> <span className="hint">{tr('risk.score', { score: risk.score })}</span>
          </p>
          <ul aria-label={tr('risk.reasons')}>
            {risk.reasons.map((reason) => (
              <li key={reason.code}>{named(lang, 'risk.reason.', reason.code).replace('{count}', String(reason.count))}</li>
            ))}
          </ul>
          <p className="hint">{tr('risk.informs')}</p>
        </div>
      )}
    </section>
  );
}
