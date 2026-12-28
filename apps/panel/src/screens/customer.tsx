// One customer (spec 18.6): who they are, what they bought, the addresses they used, the segments they are in, and
// the two things the merchant writes: notes and tags, and the marketing consent. The consent is never assumed: it
// stays «not asked» until the customer said yes or no, or the merchant records what they said.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Consent, CustomerDetail } from '../api/customers-api.ts';
import { named } from '../lib/i18n.ts';
import { listSeparator } from '../lib/lang.ts';
import { formatMinor } from '../lib/money.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { SelectField, TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { Fact, statusWord } from './order-parts.tsx';
import { dayText } from './customers.tsx';
import { CustomerPointsCard } from './customer-points.tsx';
import { canOpen } from '../lib/access.ts';

const TAG_MAX = 40;
const CONSENTS: readonly Consent[] = ['unknown', 'yes', 'no'];

export function CustomerScreen({ customerId }: { readonly customerId: string }): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const loader = useLoad<CustomerDetail>(() => api.customers.get(store.id, customerId), `${store.id}|${customerId}`);
  return <Loaded loader={loader}>{(customer) => <Body customer={customer} onChanged={loader.set} />}</Loaded>;
}

function Body({ customer, onChanged }: { readonly customer: CustomerDetail; readonly onChanged: (customer: CustomerDetail) => void }): ReactElement {
  const { lang, tr } = usePanel();
  const store = useStore();
  const name = customer.erased ? tr('customers.erased') : customer.name === '' ? customer.phone : customer.name;
  return (
    <>
      <PageHead title={tr('customer.title', { name })}>
        <a className="btn" href={hashOf({ screen: 'customers', storeId: store.id })}>
          {tr('customer.back')}
        </a>
      </PageHead>
      {customer.erased ? <p className="notice">{tr('customer.erased.note')}</p> : null}
      <section className="card" aria-label={tr('customer.title', { name })}>
        <dl className="facts">
          <Fact label={tr('customer.phone')} ltr>{customer.erased ? '' : customer.phone}</Fact>
          <Fact label={tr('customer.email')} ltr>{customer.email}</Fact>
          <Fact label={tr('customer.language')}>{named(lang, 'customer.lang.', customer.language)}</Fact>
          <Fact label={tr('customer.since')}>{dayText(lang, customer.createdAt)}</Fact>
          <Fact label={tr('customer.orders')}>{String(customer.ordersCount)}</Fact>
          <Fact label={tr('customer.spent')}>{formatMinor(customer.spentMinor, store.currency, lang)}</Fact>
          <Fact label={tr('customer.segments')}>{customer.segments.length === 0 ? tr('customer.segments.none') : customer.segments.map((s) => s.name).join(listSeparator(lang))}</Fact>
        </dl>
      </section>
      {customer.erased ? null : <CustomerForm key={`${customer.id}|${customer.consentAt ?? ''}|${customer.notes}|${customer.tags.join(',')}`} customer={customer} onChanged={onChanged} />}
      {canOpen(store, 'loyalty') && !customer.erased ? <CustomerPointsCard customerId={customer.id} /> : null}
      <Addresses customer={customer} />
      <Orders customer={customer} />
    </>
  );
}

/** Tags are written with commas (Arabic or Latin) between them. */
const tagsOf = (text: string): readonly string[] => text.split(/[,،]/u).map((tag) => tag.trim()).filter((tag) => tag !== '');

function CustomerForm({ customer, onChanged }: { readonly customer: CustomerDetail; readonly onChanged: (customer: CustomerDetail) => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const [notes, setNotes] = useState(customer.notes);
  const [tags, setTags] = useState(customer.tags.join(listSeparator(lang)));
  const [consent, setConsent] = useState<Consent>(customer.marketingConsent);
  const [tagError, setTagError] = useState<string | undefined>(undefined);
  const action = useAction();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const list = tagsOf(tags);
    if (list.some((tag) => tag.length > TAG_MAX)) {
      setTagError(tr('customer.err.tag'));
      return;
    }
    setTagError(undefined);
    // Only what changed is sent, so saving a note can never touch a consent someone else recorded meanwhile.
    const body = {
      ...(notes === customer.notes ? {} : { notes }),
      ...(list.join('\u0000') === customer.tags.join('\u0000') ? {} : { tags: list }),
      ...(consent === customer.marketingConsent ? {} : { marketingConsent: consent }),
    };
    const saved = await action.run(() => api.customers.update(store.id, customer.id, body));
    if (saved === undefined) return;
    notify(tr('customer.saved'));
    onChanged(saved);
  }

  return (
    <form className="card" aria-label={tr('customer.save')} onSubmit={(event) => void submit(event)} noValidate>
      <SelectField label={tr('customer.consent')} value={consent} onChange={(value) => setConsent(CONSENTS.find((c) => c === value) ?? 'unknown')}>
        {CONSENTS.map((c) => (
          <option key={c} value={c}>
            {named(lang, 'consent.', c)}
          </option>
        ))}
      </SelectField>
      <p className="hint">{tr('customer.consent.hint')}</p>
      {customer.consentAt === null ? null : <p className="hint">{tr('customer.consent.since', { date: dayText(lang, customer.consentAt), source: named(lang, 'consent.source.', customer.consentSource ?? '') })}</p>}
      <TextField label={tr('customer.tags')} value={tags} onChange={setTags} hint={tr('customer.tags.hint')} error={tagError} />
      <TextField label={tr('customer.notes')} value={notes} onChange={setNotes} hint={tr('customer.notes.hint')} multiline maxLength={4000} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('customer.save')}
      </button>
    </form>
  );
}

function Addresses({ customer }: { readonly customer: CustomerDetail }): ReactElement {
  const { lang, tr } = usePanel();
  return (
    <section aria-labelledby="addresses-title">
      <h2 id="addresses-title" className="section-title">
        {tr('customer.addresses')}
      </h2>
      {customer.addresses.length === 0 ? (
        <Empty title={tr('customer.addresses.none')} />
      ) : (
        <ul className="plain">
          {customer.addresses.map((a) => (
            <li key={a.id}>{[a.city, a.line1, a.line2, a.notes].filter((part) => part !== '').join(listSeparator(lang))}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Orders({ customer }: { readonly customer: CustomerDetail }): ReactElement {
  const { lang, tr } = usePanel();
  const store = useStore();
  return (
    <section aria-labelledby="customer-orders-title">
      <h2 id="customer-orders-title" className="section-title">
        {tr('customer.orders.title')}
      </h2>
      {customer.orders.length === 0 ? (
        <Empty title={tr('customer.orders.none')} />
      ) : (
        <div className="table-wrap">
          <table aria-label={tr('customer.orders.table')}>
            <thead>
              <tr>
                <th scope="col">{tr('orders.col.number')}</th>
                <th scope="col">{tr('orders.col.status')}</th>
                <th scope="col">{tr('orders.col.total')}</th>
                <th scope="col">{tr('orders.col.date')}</th>
              </tr>
            </thead>
            <tbody>
              {customer.orders.map((order) => (
                <tr key={order.id}>
                  <td>
                    <a href={hashOf({ screen: 'order', storeId: store.id, orderId: order.id })}>#{order.number}</a>
                  </td>
                  <td>{statusWord(lang, 'order', order.status)}</td>
                  <td>{formatMinor(order.totalMinor, order.currency, lang)}</td>
                  <td>{dayText(lang, order.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
