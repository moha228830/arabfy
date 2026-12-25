// The printed order sheet (spec 10.5): what the merchant packs with and reads on the phone to the courier. It opens in
// a page of its own so it prints without the panel around it, and it says on its face that it is NOT a tax invoice:
// the words come from the server (`notAnInvoice`), in the language of the panel.
import type { ReactElement } from 'react';
import type { OrderSheet } from '../api/sales-schemas.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { Fact, LinesTable, Pills, Totals, methodName, zoneText } from './order-parts.tsx';

export function SheetView({ sheet }: { readonly sheet: OrderSheet }): ReactElement {
  const { lang, tr } = usePanel();
  const { order } = sheet;
  const placed = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(order.createdAt));
  return (
    <article className="sheet">
      <p className="notice sheet-note">
        <strong>{sheet.notAnInvoice[lang]}</strong>
      </p>
      <dl className="facts">
        <Fact label={tr('orders.col.number')}>{`#${String(order.number)}`}</Fact>
        <Fact label={tr('order.placed')}>{placed}</Fact>
        <Fact label={tr('order.method')}>{methodName(order, lang)}</Fact>
        <Fact label={tr('order.zone')}>{zoneText(order, lang)}</Fact>
        <Fact label={tr('order.customer.name')}>{order.customer.name}</Fact>
        <Fact label={tr('order.customer.phone')} ltr>{order.customer.phone}</Fact>
        <Fact label={tr('order.address.city')}>{order.address.city}</Fact>
        <Fact label={tr('order.address.line')}>{[order.address.line1, order.address.line2].filter((line) => line !== '').join(' / ')}</Fact>
        <Fact label={tr('order.address.notes')}>{order.address.notes}</Fact>
      </dl>
      <LinesTable order={order} />
      <Totals order={order} />
    </article>
  );
}

export function SheetScreen({ orderId }: { readonly orderId: string }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad<OrderSheet>(() => api.orders.sheet(store.id, orderId), `${store.id}|${orderId}`);
  return (
    <Loaded loader={loader}>
      {(sheet) => (
        <>
          <PageHead title={tr('sheet.title', { number: sheet.order.number })}>
            <Pills status={sheet.order.status} fulfilment={sheet.order.fulfilmentStatus} payment={sheet.order.paymentStatus} />
            <button type="button" className="primary no-print" onClick={() => globalThis.print()}>
              {tr('sheet.print')}
            </button>
          </PageHead>
          <SheetView sheet={sheet} />
        </>
      )}
    </Loaded>
  );
}
