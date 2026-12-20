// Collections (spec 9.1): a named group of products. One form makes a collection; choosing one from the list
// opens its text, its status and the products in it.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Collection, ProductSummary } from '../api/schemas.ts';
import { pick } from '../lib/i18n.ts';
import { loadProducts } from '../lib/products.ts';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded, PageHead, StatusPill } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function CollectionsScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const list = useLoad<readonly Collection[]>(() => api.collections.list(store.id), store.id);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  return (
    <>
      <PageHead title={tr('collections.title')} />
      <NewCollection onCreated={(made) => { setChosen(made.id); list.reload(); }} />
      <Loaded loader={list}>
        {(collections) => (
          <>
            {collections.length === 0 ? <Empty title={tr('collections.empty')} hint={tr('collections.empty.hint')} /> : <CollectionList collections={collections} chosen={chosen} onChoose={setChosen} />}
            {collections.map((collection) =>
              collection.id === chosen ? <CollectionEditor key={collection.id} collection={collection} onSaved={list.reload} /> : null,
            )}
          </>
        )}
      </Loaded>
    </>
  );
}

function NewCollection({ onCreated }: { readonly onCreated: (collection: Collection) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [ar, setAr] = useState('');
  const [en, setEn] = useState('');
  const [missing, setMissing] = useState(false);
  const action = useAction();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (ar.trim() === '' && en.trim() === '') {
      setMissing(true);
      return;
    }
    const made = await action.run(() => api.collections.create(store.id, { ...(ar.trim() === '' ? {} : { titleAr: ar.trim() }), ...(en.trim() === '' ? {} : { titleEn: en.trim() }) }));
    if (made === undefined) return;
    notify(tr('collections.created'));
    setAr('');
    setEn('');
    onCreated(made);
  }

  return (
    <form className="card" aria-label={tr('collections.new')} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{tr('collections.new')}</h2>
      <div className="field-pair">
        <TextField label={tr('collections.name.ar')} value={ar} onChange={(value) => { setAr(value); setMissing(false); }} lang="ar" dir="rtl" invalid={missing} />
        <TextField label={tr('collections.name.en')} value={en} onChange={(value) => { setEn(value); setMissing(false); }} lang="en" dir="ltr" invalid={missing} />
      </div>
      {missing ? (
        <p className="notice error" role="alert">
          {tr('collections.titleRequired')}
        </p>
      ) : null}
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('collections.create')}
      </button>
    </form>
  );
}

function CollectionList({ collections, chosen, onChoose }: { readonly collections: readonly Collection[]; readonly chosen: string | undefined; readonly onChoose: (id: string) => void }): ReactElement {
  const { lang, tr } = usePanel();
  return (
    <div className="table-wrap">
      <table aria-label={tr('collections.list')}>
        <tbody>
          {collections.map((collection) => (
            <tr key={collection.id}>
              <td>
                <button type="button" className="link" aria-pressed={collection.id === chosen} onClick={() => onChoose(collection.id)}>
                  {pick(lang, collection.titleAr, collection.titleEn)}
                </button>
              </td>
              <td>
                <StatusPill status={collection.status} />
              </td>
              <td>{tr('collections.count', { count: collection.productIds.length })}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CollectionEditor({ collection, onSaved }: { readonly collection: Collection; readonly onSaved: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const [ar, setAr] = useState(collection.titleAr);
  const [en, setEn] = useState(collection.titleEn);
  const [status, setStatus] = useState<string>(collection.status);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set(collection.productIds));
  const products = useLoad<readonly ProductSummary[]>(async () => (await loadProducts(api, store.id)).items, store.id);
  const details = useAction();
  const members = useAction();

  async function saveDetails(event: FormEvent): Promise<void> {
    event.preventDefault();
    const saved = await details.run(() => api.collections.update(store.id, collection.id, { titleAr: ar, titleEn: en, status }));
    if (saved === undefined) return;
    notify(tr('collections.saved'));
    onSaved();
  }

  async function saveMembers(): Promise<void> {
    const saved = await members.run(() => api.collections.setProducts(store.id, collection.id, [...picked]));
    if (saved === undefined) return;
    notify(tr('collections.products.saved'));
    onSaved();
  }

  const toggle = (id: string, on: boolean): void =>
    setPicked((was) => {
      const next = new Set(was);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <section className="card" aria-labelledby={`collection-${collection.id}`}>
      <h2 id={`collection-${collection.id}`}>{pick(lang, collection.titleAr, collection.titleEn)}</h2>
      <form aria-label={tr('collections.save')} onSubmit={(event) => void saveDetails(event)} noValidate>
        <div className="field-pair">
          <TextField label={tr('collections.name.ar')} value={ar} onChange={setAr} lang="ar" dir="rtl" />
          <TextField label={tr('collections.name.en')} value={en} onChange={setEn} lang="en" dir="ltr" />
        </div>
        <SelectField label={tr('collections.status')} value={status} onChange={setStatus}>
          <option value="draft">{tr('status.draft')}</option>
          <option value="active">{tr('status.active')}</option>
          <option value="archived">{tr('status.archived')}</option>
        </SelectField>
        <ErrorNotice error={details.error} />
        <button type="submit" className="primary" disabled={details.busy}>
          {tr('collections.save')}
        </button>
      </form>
      <fieldset className="field-set">
        <legend>{tr('collections.products')}</legend>
        <Loaded loader={products}>
          {(all) =>
            all.length === 0 ? (
              <p className="hint">{tr('collections.products.none')}</p>
            ) : (
              all.map((product) => <CheckField key={product.id} label={pick(lang, product.titleAr, product.titleEn)} checked={picked.has(product.id)} onChange={(on) => toggle(product.id, on)} />)
            )
          }
        </Loaded>
      </fieldset>
      <ErrorNotice error={members.error} />
      <button type="button" className="primary" disabled={members.busy} onClick={() => void saveMembers()}>
        {tr('collections.products.save')}
      </button>
    </section>
  );
}
