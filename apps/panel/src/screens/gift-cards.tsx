// Gift cards (spec 18.14): the list, a card's movements, issuing one (the code is shown once), and which products are cards.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { GiftCard } from '../api/marketing-api.ts';
import type { SearchHit } from '../api/schemas.ts';
import { named, pick } from '../lib/i18n.ts';
import { digitsOf, formatMinor, majorToMinor } from '../lib/money.ts';
import { useConfirm } from '../ui/confirm.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { SelectField, TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { dayText } from './customers.tsx';

export function GiftCardsScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const list = useLoad(() => api.giftCards.list(store.id), store.id);
  const [open, setOpen] = useState<string | undefined>(undefined);
  return (
    <>
      <PageHead title={tr('gc.title')} />
      <p className="hint">{tr('gc.hint')}</p>
      <Loaded loader={list}>{({ cards }) => (cards.length === 0 ? <Empty title={tr('gc.empty')} /> : <Cards cards={cards} onOpen={setOpen} onChanged={list.reload} />)}</Loaded>
      {open === undefined ? null : <Entries key={open} cardId={open} />}
      <IssueForm onIssued={list.reload} />
      <Products />
    </>
  );
}

function Cards({ cards, onOpen, onChanged }: { readonly cards: readonly GiftCard[]; readonly onOpen: (id: string) => void; readonly onChanged: () => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();

  async function disable(card: GiftCard): Promise<void> {
    if (!(await confirm.ask(tr('gc.disable.confirm')))) return;
    const done = await action.run(() => api.giftCards.disable(store.id, card.id));
    if (done === undefined) return;
    notify(tr('gc.disabled'));
    onChanged();
  }

  return (
    <>
      {confirm.dialog}
      <ErrorNotice error={action.error} />
      <div className="table-wrap">
        <table aria-label={tr('gc.table')}>
          <thead>
            <tr>
              <th scope="col">{tr('gc.col.code')}</th>
              <th scope="col">{tr('gc.col.initial')}</th>
              <th scope="col">{tr('gc.col.balance')}</th>
              <th scope="col">{tr('gc.col.status')}</th>
              <th scope="col">{tr('gc.col.expiry')}</th>
              <th scope="col">{tr('gc.col.customer')}</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {cards.map((card) => (
              <tr key={card.id}>
                <td dir="ltr">…{card.last4}</td>
                <td dir="ltr">{formatMinor(card.initialMinor, card.currency, lang)}</td>
                <td dir="ltr">{formatMinor(card.balanceMinor, card.currency, lang)}</td>
                <td>{tr(card.status === 'active' ? 'gc.status.active' : 'gc.status.disabled')}</td>
                <td>{card.expiresAt === null ? tr('gc.never') : dayText(lang, card.expiresAt)}</td>
                <td>{card.customerName}</td>
                <td>
                  <button type="button" className="bordered" onClick={() => onOpen(card.id)}>
                    {tr('gc.open')}
                  </button>
                  {card.status === 'active' ? (
                    <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void disable(card)}>
                      {tr('gc.disable')}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Entries({ cardId }: { readonly cardId: string }): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.giftCards.get(store.id, cardId), `${store.id}|${cardId}`);
  return (
    <Loaded loader={loader}>
      {(card) => (
        <section className="card" aria-label={tr('gc.entries', { digits: card.last4 })}>
          <h2>{tr('gc.entries', { digits: card.last4 })}</h2>
          {card.note === '' ? null : <p className="hint">{card.note}</p>}
          <ul className="plain">
            {card.entries.map((entry, index) => (
              <li key={`${entry.at}|${String(index)}`}>
                {named(lang, 'gc.entry.', entry.kind)} · <span dir="ltr">{formatMinor(entry.amountMinor, card.currency, lang)}</span>
                {entry.orderNumber === null ? '' : ` · ${tr('gc.order_n', { n: entry.orderNumber })}`} · {dayText(lang, entry.at)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </Loaded>
  );
}

function IssueForm({ onIssued }: { readonly onIssued: () => void }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const [value, setValue] = useState('');
  const [expires, setExpires] = useState('');
  const [note, setNote] = useState('');
  const [customer, setCustomer] = useState('');
  const [code, setCode] = useState<string | undefined>(undefined);
  const [bad, setBad] = useState(false);
  const action = useAction();
  // An account without the customers' scope issues a card to nobody: the list is simply not offered.
  const customers = useLoad(() => api.customers.list(store.id, { limit: 100 }).then((page) => page.items, () => []), `gift-customers|${store.id}`);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const minor = majorToMinor(value, digitsOf(store.currency));
    if (minor === undefined || minor === '0') {
      setBad(true);
      return;
    }
    const issued = await action.run(() => api.giftCards.issue(store.id, { valueMinor: minor, ...(expires === '' ? {} : { expiresOn: expires }), ...(note.trim() === '' ? {} : { note: note.trim() }), ...(customer === '' ? {} : { customerId: customer }) }));
    if (issued === undefined) return;
    setCode(issued.code);
    setValue('');
    setExpires('');
    setNote('');
    setCustomer('');
    onIssued();
  }

  return (
    <form className="card" aria-label={tr('gc.new')} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{tr('gc.new')}</h2>
      <div className="field-pair">
        <TextField label={tr('gc.value', { currency: store.currency })} value={value} onChange={(v) => { setValue(v); setBad(false); }} dir="ltr" inputMode="decimal" error={bad ? tr('gc.value.bad') : undefined} required />
        <TextField label={tr('gc.expires')} value={expires} onChange={setExpires} dir="ltr" type="date" />
      </div>
      <SelectField label={tr('gc.customer')} value={customer} onChange={setCustomer}>
        <option value="">{tr('gc.customer.none')}</option>
        {(customers.load.state === 'ready' ? customers.load.data : []).map((c) => (
          <option key={c.id} value={c.id}>
            {c.name === '' ? c.phone : c.name}
          </option>
        ))}
      </SelectField>
      <TextField label={tr('gc.note')} value={note} onChange={setNote} maxLength={500} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('gc.issue')}
      </button>
      {code === undefined ? null : (
        <div className="notice" role="status">
          <label htmlFor="gift-code">{tr('gc.code')}</label>
          <input id="gift-code" readOnly dir="ltr" value={code} onFocus={(event) => event.currentTarget.select()} />
          <button type="button" className="bordered" onClick={() => setCode(undefined)}>
            {tr('gc.code.done')}
          </button>
        </div>
      )}
    </form>
  );
}

function Products(): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const marked = useLoad(() => api.giftCards.products(store.id), `gift-products|${store.id}`);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<readonly SearchHit[]>([]);
  const action = useAction();

  async function search(event: FormEvent): Promise<void> {
    event.preventDefault();
    const found = await action.run(() => api.products.search(store.id, query.trim()));
    if (found !== undefined) setHits(found);
  }
  async function change(run: () => Promise<void>): Promise<void> {
    const done = await action.run(async () => {
      await run();
      return true;
    });
    if (done === undefined) return;
    setHits([]);
    marked.reload();
  }

  return (
    <section className="card" aria-label={tr('gc.products')}>
      <h2>{tr('gc.products')}</h2>
      <p className="hint">{tr('gc.products.hint')}</p>
      <Loaded loader={marked}>
        {({ products }) =>
          products.length === 0 ? (
            <p className="hint">{tr('gc.products.none')}</p>
          ) : (
            <ul className="plain">
              {products.map((p) => (
                <li key={p.productId}>
                  {pick(lang, p.titleAr, p.titleEn)}{' '}
                  <button type="button" className="bordered" disabled={action.busy} onClick={() => void change(() => api.giftCards.unmark(store.id, p.productId))}>
                    {tr('gc.products.remove', { item: pick(lang, p.titleAr, p.titleEn) })}
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
      <form onSubmit={(event) => void search(event)} noValidate>
        <TextField label={tr('gc.products.search')} value={query} onChange={setQuery} />
        <button type="submit" className="bordered" disabled={action.busy || query.trim() === ''}>
          {tr('gc.products.find')}
        </button>
      </form>
      {hits.map((hit) => (
        <button key={hit.id} type="button" className="bordered" disabled={action.busy} onClick={() => void change(() => api.giftCards.mark(store.id, hit.id))}>
          {tr('gc.products.add', { item: pick(lang, hit.titleAr, hit.titleEn) })}
        </button>
      ))}
      <ErrorNotice error={action.error} />
    </section>
  );
}
