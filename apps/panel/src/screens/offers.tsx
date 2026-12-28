// The offer after a purchase (spec 18.15): each offer with what its versions did, and the form of a new one.
import { useState, type ReactElement } from 'react';
import type { Offer, OfferBody, OfferReport } from '../api/engagement-api.ts';
import { pick } from '../lib/i18n.ts';
import { formatMinor } from '../lib/money.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

interface Choice {
  readonly id: string;
  readonly label: string;
}

interface VersionDraft {
  readonly productId: string;
  readonly percent: string;
  readonly headlineAr: string;
  readonly headlineEn: string;
}

const BLANK: VersionDraft = { productId: '', percent: '10', headlineAr: '', headlineEn: '' };

const moment = (value: string): string | null => (value === '' ? null : new Date(value).toISOString());
const versionOf = (draft: VersionDraft): OfferBody['versions'][number] => ({ productId: draft.productId, percent: Number(draft.percent), headlineAr: draft.headlineAr, headlineEn: draft.headlineEn });

export function OffersScreen(): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const offers = useLoad(() => api.offers.list(store.id), store.id);
  const products = useLoad(async () => (await api.products.list(store.id, { status: 'active', limit: 100 })).items.map((p) => ({ id: p.id, label: pick(lang, p.titleAr, p.titleEn) })), `${store.id}|${lang}`);
  const collections = useLoad(async () => (await api.collections.list(store.id)).map((c) => ({ id: c.id, label: pick(lang, c.titleAr, c.titleEn) })), `${store.id}|${lang}`);

  return (
    <>
      <PageHead title={tr('offers.title')} />
      <p className="hint">{tr('offers.hint')}</p>
      <Loaded loader={offers}>
        {({ items }) => (items.length === 0 ? <Empty title={tr('offers.empty')} /> : items.map((report) => <OfferCard key={report.offer.id} report={report} onChanged={offers.reload} />))}
      </Loaded>
      <Loaded loader={products}>{(found) => <Loaded loader={collections}>{(shelves) => <NewOffer products={found} collections={shelves} onCreated={offers.reload} />}</Loaded>}</Loaded>
    </>
  );
}

function OfferCard({ report, onChanged }: { readonly report: OfferReport; readonly onChanged: () => void }): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const { offer, versions, verdict } = report;

  async function change(work: () => Promise<void>): Promise<void> {
    const done = await action.run(async () => {
      await work();
      return true;
    });
    if (done !== undefined) onChanged();
  }

  async function remove(): Promise<void> {
    if (await confirm.ask(tr('offers.delete.confirm'))) await change(() => api.offers.remove(store.id, offer.id));
  }

  const percentOf = (code: Offer['versions'][number]['code']): number => offer.versions.find((v) => v.code === code)?.percent ?? 0;

  return (
    <article className="card" aria-label={offer.name}>
      {confirm.dialog}
      <h2 dir="auto">{offer.name}</h2>
      <p>
        <span className={offer.status === 'active' ? 'pill live' : 'pill'}>{tr(`offers.status.${offer.status}`)}</span> <span className="hint">{tr(`offers.trigger.${offer.trigger.kind}`)}</span>
      </p>
      <div className="table-wrap">
        <table aria-label={offer.name}>
          <thead>
            <tr>
              <th scope="col">{tr('offers.col.version')}</th>
              <th scope="col">{tr('offers.percent')}</th>
              <th scope="col">{tr('offers.col.shown')}</th>
              <th scope="col">{tr('offers.col.accepted')}</th>
              <th scope="col">{tr('offers.col.rate')}</th>
              <th scope="col">{tr('offers.col.revenue')}</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((version) => (
              <tr key={version.code}>
                <th scope="row">{tr(`offers.version.${version.code}`)}</th>
                <td>{percentOf(version.code)}%</td>
                <td>{version.shown}</td>
                <td>{version.accepted}</td>
                <td>{version.shown === 0 ? '—' : `${String(Math.round((version.accepted * 1000) / version.shown) / 10)}%`}</td>
                <td>{formatMinor(version.revenueMinor, store.currency, lang)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>{tr(`offers.verdict.${verdict}`)}</p>
      <ErrorNotice error={action.error} />
      <div className="row">
        {offer.status === 'active' ? (
          <button type="button" className="bordered" disabled={action.busy} onClick={() => void change(() => api.offers.pause(store.id, offer.id))}>
            {tr('offers.pause')}
          </button>
        ) : (
          <button type="button" className="primary" disabled={action.busy} onClick={() => void change(() => api.offers.activate(store.id, offer.id))}>
            {tr('offers.activate')}
          </button>
        )}
        <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove()}>
          {tr('offers.delete')}
        </button>
      </div>
    </article>
  );
}

function NewOffer({ products, collections, onCreated }: { readonly products: readonly Choice[]; readonly collections: readonly Choice[]; readonly onCreated: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<OfferBody['trigger']['kind']>('any');
  const [target, setTarget] = useState('');
  const [starts, setStarts] = useState('');
  const [ends, setEnds] = useState('');
  const [split, setSplit] = useState('50');
  const [twice, setTwice] = useState(false);
  const [a, setA] = useState(BLANK);
  const [b, setB] = useState(BLANK);
  const choices = kind === 'product' ? products : collections;

  async function create(): Promise<void> {
    const made = await action.run(() =>
      api.offers.create(store.id, {
        name,
        trigger: { kind, id: kind === 'any' ? null : target },
        startsAt: moment(starts),
        endsAt: moment(ends),
        splitPercent: Number(split),
        versions: twice ? [versionOf(a), versionOf(b)] : [versionOf(a)],
      }),
    );
    if (made === undefined) return;
    notify(tr('offers.created'));
    onCreated();
  }

  return (
    <section className="card" aria-labelledby="new-offer">
      <h2 id="new-offer">{tr('offers.new')}</h2>
      <TextField label={tr('offers.name')} value={name} onChange={setName} maxLength={120} required />
      <SelectField
        label={tr('offers.trigger')}
        value={kind}
        onChange={(value) => {
          setKind(value === 'product' ? 'product' : value === 'category' ? 'category' : 'any');
          setTarget('');
        }}
      >
        <option value="any">{tr('offers.trigger.any')}</option>
        <option value="product">{tr('offers.trigger.product')}</option>
        <option value="category">{tr('offers.trigger.category')}</option>
      </SelectField>
      {kind === 'any' ? null : (
        <SelectField label={tr('offers.trigger.pick')} value={target} onChange={setTarget}>
          <option value="">—</option>
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </SelectField>
      )}
      <div className="field-pair">
        <TextField label={tr('offers.starts')} type="datetime-local" value={starts} onChange={setStarts} />
        <TextField label={tr('offers.ends')} type="datetime-local" value={ends} onChange={setEnds} />
      </div>
      <VersionFields code="a" products={products} draft={a} onChange={setA} />
      <CheckField label={tr('offers.test')} checked={twice} onChange={setTwice} />
      {twice ? (
        <>
          <VersionFields code="b" products={products} draft={b} onChange={setB} />
          <TextField label={tr('offers.split')} value={split} onChange={setSplit} inputMode="numeric" />
        </>
      ) : null}
      <ErrorNotice error={action.error} />
      <button type="button" className="primary" disabled={action.busy} onClick={() => void create()}>
        {tr('offers.create')}
      </button>
    </section>
  );
}

function VersionFields({ code, products, draft, onChange }: { readonly code: 'a' | 'b'; readonly products: readonly Choice[]; readonly draft: VersionDraft; readonly onChange: (next: VersionDraft) => void }): ReactElement {
  const { tr } = usePanel();
  return (
    <fieldset>
      <legend>{tr(`offers.version.${code}`)}</legend>
      <SelectField label={tr('offers.product')} value={draft.productId} onChange={(productId) => onChange({ ...draft, productId })}>
        <option value="">—</option>
        {products.map((product) => (
          <option key={product.id} value={product.id}>
            {product.label}
          </option>
        ))}
      </SelectField>
      <TextField label={tr('offers.percent')} value={draft.percent} onChange={(percent) => onChange({ ...draft, percent })} inputMode="decimal" />
      <TextField label={tr('offers.headline.ar')} value={draft.headlineAr} onChange={(headlineAr) => onChange({ ...draft, headlineAr })} maxLength={120} dir="rtl" />
      <TextField label={tr('offers.headline.en')} value={draft.headlineEn} onChange={(headlineEn) => onChange({ ...draft, headlineEn })} maxLength={120} dir="ltr" />
    </fieldset>
  );
}
