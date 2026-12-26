// The customers (spec 18.6): one per phone number, with the orders and the money counted from the orders, searched by
// name, phone or e-mail and narrowed to a segment or a tag; the segments sit below the list.
import { useState, type ReactElement } from 'react';
import type { CustomerSummary } from '../api/customers-api.ts';
import { named, type Lang } from '../lib/i18n.ts';
import { listSeparator } from '../lib/lang.ts';
import { formatMinor } from '../lib/money.ts';
import { cursorPages } from '../lib/paging.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { SelectField, TextField } from '../ui/fields.tsx';
import { Empty, Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { SegmentsSection } from './segments.tsx';

const PAGE = 50;

export function dayText(lang: Lang, iso: string): string {
  return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso));
}

export function CustomersScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const [search, setSearch] = useState('');
  const [segment, setSegment] = useState('');
  const [tag, setTag] = useState('');
  const [pages, setPages] = useState(1);
  const segments = useLoad(() => api.segments.list(store.id), store.id);
  const key = `${store.id}|${search}|${segment}|${tag}|${String(pages)}`;
  const customers = useLoad(
    () =>
      cursorPages(pages, (cursor) =>
        api.customers.list(store.id, {
          limit: PAGE,
          ...(search.trim() === '' ? {} : { search: search.trim() }),
          ...(segment === '' ? {} : { segment }),
          ...(tag.trim() === '' ? {} : { tag: tag.trim() }),
          ...(cursor === undefined ? {} : { cursor }),
        }),
      ),
    key,
  );
  const narrow = (apply: () => void): void => {
    apply();
    setPages(1);
  };
  const filtered = search.trim() !== '' || segment !== '' || tag.trim() !== '';

  return (
    <>
      <PageHead title={tr('customers.title')} />
      <p className="hint">{tr('customers.hint')}</p>
      <div className="card">
        <div className="field-pair">
          <TextField label={tr('customers.search')} value={search} onChange={(value) => narrow(() => setSearch(value))} maxLength={200} />
          <Loaded loader={segments}>
            {(list) => (
              <SelectField label={tr('customers.filter.segment')} value={segment} onChange={(value) => narrow(() => setSegment(value))}>
                <option value="">{tr('customers.filter.segment.all')}</option>
                {list.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </SelectField>
            )}
          </Loaded>
        </div>
        <TextField label={tr('customers.filter.tag')} value={tag} onChange={(value) => narrow(() => setTag(value))} maxLength={60} />
      </div>
      <Loaded loader={customers}>
        {(list) => (
          <>
            {list.items.length === 0 ? <Empty title={tr(filtered ? 'customers.none.match' : 'customers.empty')} /> : <CustomerTable customers={list.items} />}
            {list.more ? (
              <button type="button" className="bordered" onClick={() => setPages((n) => n + 1)}>
                {tr('customers.more')}
              </button>
            ) : null}
          </>
        )}
      </Loaded>
      <Loaded loader={segments}>{(list) => <SegmentsSection segments={list} onChanged={() => { segments.reload(); customers.reload(); }} />}</Loaded>
    </>
  );
}

function CustomerTable({ customers }: { readonly customers: readonly CustomerSummary[] }): ReactElement {
  const { lang, tr } = usePanel();
  const store = useStore();
  return (
    <div className="table-wrap">
      <table aria-label={tr('customers.table')}>
        <thead>
          <tr>
            <th scope="col">{tr('customers.col.name')}</th>
            <th scope="col">{tr('customers.col.phone')}</th>
            <th scope="col">{tr('customers.col.orders')}</th>
            <th scope="col">{tr('customers.col.spent')}</th>
            <th scope="col">{tr('customers.col.last')}</th>
            <th scope="col">{tr('customers.col.consent')}</th>
            <th scope="col">{tr('customers.col.tags')}</th>
          </tr>
        </thead>
        <tbody>
          {customers.map((customer) => (
            <tr key={customer.id}>
              <td>
                <a href={hashOf({ screen: 'customer', storeId: store.id, customerId: customer.id })}>{customer.erased ? tr('customers.erased') : customer.name === '' ? tr('customers.noname') : customer.name}</a>
              </td>
              <td dir="ltr">{customer.erased ? '' : customer.phone}</td>
              <td>{customer.ordersCount}</td>
              <td>{formatMinor(customer.spentMinor, store.currency, lang)}</td>
              <td>{customer.lastOrderAt === null ? tr('customers.never') : dayText(lang, customer.lastOrderAt)}</td>
              <td>{named(lang, 'consent.', customer.marketingConsent)}</td>
              <td>{customer.tags.join(listSeparator(lang))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
