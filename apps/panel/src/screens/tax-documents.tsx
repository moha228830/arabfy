// The invoices and credit notes a store has issued (spec 18.8), newest first, each with a button that opens the printable page.
// The page is fetched with the session (a plain link would carry no token) and opened from the text the server drew.
import { useState, type ReactElement } from 'react';
import type { CreditNote, Invoice } from '../api/tax-api.ts';
import { formatMinor } from '../lib/money.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { ZatcaStateCell, useZatcaStates } from './zatca-state.tsx';

/** Opens a page of HTML the server drew in a tab of its own; nothing of it runs in the panel. */
function openPage(html: string): void {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  window.open(url, '_blank', 'noopener,noreferrer');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A button that fetches the printable page of one document and opens it, in the language asked. */
export function PrintButton({ kind, id, lang }: { readonly kind: 'invoices' | 'credit-notes'; readonly id: string; readonly lang: 'ar' | 'en' }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const action = useAction();
  async function print(): Promise<void> {
    const page = await action.run(() => api.tax.printed(store.id, kind, id, lang));
    if (page !== undefined) openPage(page.text);
  }
  return (
    <>
      <button type="button" className="bordered" disabled={action.busy} data-print={`${kind}:${lang}`} onClick={() => void print()}>
        {tr(lang === 'ar' ? 'tax.print.ar' : 'tax.print.en')}
      </button>
      <ErrorNotice error={action.error} />
    </>
  );
}

const when = (lang: string, iso: string): string => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso));

export function TaxDocumentsSection(): ReactElement {
  return (
    <>
      <InvoicesTable />
      <CreditNotesTable />
    </>
  );
}

function InvoicesTable(): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const [more, setMore] = useState<readonly Invoice[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const first = useLoad(() => api.tax.invoices(store.id), store.id);
  const action = useAction();
  const states = useZatcaStates('invoice', [...(first.load.state === 'ready' ? first.load.data.items : []), ...more].map((i) => i.id));
  async function showMore(next: string): Promise<void> {
    const page = await action.run(() => api.tax.invoices(store.id, next));
    if (page === undefined) return;
    setMore((was) => [...was, ...page.items]);
    setCursor(page.nextCursor);
  }
  return (
    <section aria-labelledby="inv-title">
      <h2 id="inv-title" className="section-title">
        {tr('tax.invoices.title')}
      </h2>
      <Loaded loader={first}>
        {(page) => {
          const items = [...page.items, ...more];
          const next = cursor === undefined ? page.nextCursor : cursor;
          if (items.length === 0) return <Empty title={tr('tax.invoices.empty')} />;
          return (
            <>
              <div className="table-wrap">
                <table aria-label={tr('tax.invoices.table')}>
                  <thead>
                    <tr>
                      <th scope="col">{tr('tax.col.number')}</th>
                      <th scope="col">{tr('tax.col.order')}</th>
                      <th scope="col">{tr('tax.col.date')}</th>
                      <th scope="col">{tr('tax.col.tax')}</th>
                      <th scope="col">{tr('tax.col.total')}</th>
                      {states === undefined ? null : <th scope="col">{tr('zatca.doc.column')}</th>}
                      <th scope="col" />
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((invoice) => (
                      <tr key={invoice.id}>
                        <td dir="ltr">{invoice.number}</td>
                        <td>
                          <a href={hashOf({ screen: 'order', storeId: store.id, orderId: invoice.orderId })}>{`#${String(invoice.orderNumber)}`}</a>
                        </td>
                        <td>{when(lang, invoice.issuedAt)}</td>
                        <td dir="ltr">{formatMinor(invoice.taxMinor, invoice.currency, lang)}</td>
                        <td dir="ltr">{formatMinor(invoice.totalMinor, invoice.currency, lang)}</td>
                        {states === undefined ? null : <ZatcaStateCell states={states} id={invoice.id} />}
                        <td>
                          <div className="row">
                            <PrintButton kind="invoices" id={invoice.id} lang="ar" />
                            <PrintButton kind="invoices" id={invoice.id} lang="en" />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ErrorNotice error={action.error} />
              {next === null ? null : (
                <button type="button" className="bordered" disabled={action.busy} onClick={() => void showMore(next)}>
                  {tr('tax.more')}
                </button>
              )}
            </>
          );
        }}
      </Loaded>
    </section>
  );
}

function CreditNotesTable(): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const [more, setMore] = useState<readonly CreditNote[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const first = useLoad(() => api.tax.creditNotes(store.id), store.id);
  const action = useAction();
  const states = useZatcaStates('credit_note', [...(first.load.state === 'ready' ? first.load.data.items : []), ...more].map((n) => n.id));
  async function showMore(next: string): Promise<void> {
    const page = await action.run(() => api.tax.creditNotes(store.id, next));
    if (page === undefined) return;
    setMore((was) => [...was, ...page.items]);
    setCursor(page.nextCursor);
  }
  return (
    <section aria-labelledby="note-title">
      <h2 id="note-title" className="section-title">
        {tr('tax.notes.title')}
      </h2>
      <Loaded loader={first}>
        {(page) => {
          const items = [...page.items, ...more];
          const next = cursor === undefined ? page.nextCursor : cursor;
          if (items.length === 0) return <Empty title={tr('tax.notes.empty')} />;
          return (
            <>
              <div className="table-wrap">
                <table aria-label={tr('tax.notes.table')}>
                  <thead>
                    <tr>
                      <th scope="col">{tr('tax.col.number')}</th>
                      <th scope="col">{tr('tax.col.invoice')}</th>
                      <th scope="col">{tr('tax.col.kind')}</th>
                      <th scope="col">{tr('tax.col.date')}</th>
                      <th scope="col">{tr('tax.col.tax')}</th>
                      <th scope="col">{tr('tax.col.total')}</th>
                      {states === undefined ? null : <th scope="col">{tr('zatca.doc.column')}</th>}
                      <th scope="col" />
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((note) => (
                      <tr key={note.id}>
                        <td dir="ltr">{note.number}</td>
                        <td dir="ltr">{note.invoiceNumber}</td>
                        <td>{note.kind === 'partial' ? tr('tax.kind.partial') : note.kind === 'return' ? tr('tax.kind.return') : tr('tax.kind.close')}</td>
                        <td>{when(lang, note.issuedAt)}</td>
                        <td dir="ltr">{formatMinor(note.taxMinor, note.currency, lang)}</td>
                        <td dir="ltr">{formatMinor(note.totalMinor, note.currency, lang)}</td>
                        {states === undefined ? null : <ZatcaStateCell states={states} id={note.id} />}
                        <td>
                          <div className="row">
                            <PrintButton kind="credit-notes" id={note.id} lang="ar" />
                            <PrintButton kind="credit-notes" id={note.id} lang="en" />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ErrorNotice error={action.error} />
              {next === null ? null : (
                <button type="button" className="bordered" disabled={action.busy} onClick={() => void showMore(next)}>
                  {tr('tax.more')}
                </button>
              )}
            </>
          );
        }}
      </Loaded>
    </section>
  );
}

/** On the order page: the invoice the order has, and the credit notes of its refunds, each printable. A store without tax shows nothing. */
export function OrderDocumentsCard({ orderId, taxed, version }: { readonly orderId: string; readonly taxed: boolean; readonly version: string }): ReactElement | null {
  const { api, tr } = usePanel();
  const store = useStore();
  const docs = useLoad(() => api.tax.documentsOfOrder(store.id, orderId), `${store.id}|${orderId}|${version}`);
  if (!taxed) return null;
  return (
    <section className="card" aria-label={tr('order.tax.title')}>
      <h2>{tr('order.tax.title')}</h2>
      <Loaded loader={docs}>
        {(found) => (
          <>
            {found.invoice === null ? <p className="hint">{tr('order.tax.none')}</p> : <DocumentRow kind="invoices" id={found.invoice.id} number={found.invoice.number} />}
            {found.creditNotes.map((note) => (
              <DocumentRow key={note.id} kind="credit-notes" id={note.id} number={note.number} />
            ))}
          </>
        )}
      </Loaded>
    </section>
  );
}

function DocumentRow({ kind, id, number }: { readonly kind: 'invoices' | 'credit-notes'; readonly id: string; readonly number: string }): ReactElement {
  return (
    <div className="row">
      <strong dir="ltr">{number}</strong>
      <PrintButton kind={kind} id={id} lang="ar" />
      <PrintButton kind={kind} id={id} lang="en" />
    </div>
  );
}
