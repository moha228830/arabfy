// Collections (spec 9.1): a named group of products. One form makes a collection; choosing one from the list
// opens its text, its status and the products in it.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Collection, ProductSummary } from '../api/schemas.ts';
import type { FieldDef } from '../api/catalog-schemas.ts';
import { digitsOf } from '../lib/money.ts';
import { draftOfRule, ruleOf, type RuleDraft } from '../lib/catalog-forms.ts';
import { pick } from '../lib/i18n.ts';
import { loadProducts } from '../lib/products.ts';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded, PageHead, StatusPill } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { CollectionFields } from './collection-fields.tsx';
import { NEW_RULE, SmartRules } from './collection-smart.tsx';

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
              collection.id === chosen ? <CollectionEditor key={collection.id} collection={collection} all={collections} onSaved={list.reload} /> : null,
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

/** The name of a collection by its id, in the language of the screen. */
function nameOf(collections: readonly Collection[], id: string, lang: 'ar' | 'en'): string {
  const found = collections.find((c) => c.id === id);
  return found === undefined ? '' : pick(lang, found.titleAr, found.titleEn);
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
                {collection.parentId === null ? null : <small className="hint"> {tr('tree.child', { parent: nameOf(collections, collection.parentId, lang) })}</small>}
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

/** Collections that may be this one's parent: not itself and not one of its own branches (the server holds the same line). */
function parentOptions(all: readonly Collection[], self: Collection): readonly Collection[] {
  const below = new Set<string>([self.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of all) if (c.parentId !== null && below.has(c.parentId) && !below.has(c.id)) { below.add(c.id); grew = true; }
  }
  return all.filter((c) => !below.has(c.id));
}

function CollectionEditor({ collection, all, onSaved }: { readonly collection: Collection; readonly all: readonly Collection[]; readonly onSaved: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const digits = digitsOf(store.currency);
  const defs = useLoad<readonly FieldDef[]>(() => api.fields.defs(store.id), store.id);
  const [parent, setParent] = useState(collection.parentId ?? '');
  const [kind, setKind] = useState<'manual' | 'smart'>(collection.kind);
  const [match, setMatch] = useState<'all' | 'any'>(collection.conditions?.match ?? 'all');
  const [rules, setRules] = useState<readonly RuleDraft[]>(() => (collection.conditions?.rules ?? []).map((r) => draftOfRule(r, digits)));
  const [ruleBad, setRuleBad] = useState(false);
  const [ar, setAr] = useState(collection.titleAr);
  const [en, setEn] = useState(collection.titleEn);
  const [status, setStatus] = useState<string>(collection.status);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set(collection.productIds));
  const products = useLoad<readonly ProductSummary[]>(async () => (await loadProducts(api, store.id)).items, store.id);
  const details = useAction();
  const members = useAction();

  async function saveDetails(event: FormEvent): Promise<void> {
    event.preventDefault();
    const allDefs = defs.load.state === 'ready' ? defs.load.data : [];
    const typeOf = (id: string): string | undefined => allDefs.find((d) => d.id === id)?.type;
    const made = rules.map((r) => ruleOf(r, digits, typeOf));
    const complete = made.flatMap((r) => (r === undefined ? [] : [r]));
    if (kind === 'smart' && (complete.length === 0 || complete.length !== made.length)) { setRuleBad(true); return; }
    const saved = await details.run(() => api.collections.update(store.id, collection.id, { titleAr: ar, titleEn: en, status, parentId: parent === '' ? null : parent, kind, ...(kind === 'smart' ? { conditions: { match, rules: complete } } : {}) }));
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
        <SelectField label={tr('tree.parent')} value={parent} onChange={setParent}>
          <option value="">{tr('tree.parent.none')}</option>
          {parentOptions(all, collection).map((c) => (
            <option key={c.id} value={c.id}>
              {pick(lang, c.titleAr, c.titleEn)}
            </option>
          ))}
        </SelectField>
        <SelectField label={tr('tree.kind')} value={kind} onChange={(value) => { setKind(value === 'smart' ? 'smart' : 'manual'); if (value === 'smart' && rules.length === 0) setRules([NEW_RULE]); }}>
          <option value="manual">{tr('tree.kind.manual')}</option>
          <option value="smart">{tr('tree.kind.smart')}</option>
        </SelectField>
        {kind === 'smart' ? (
          <>
            <SmartRules match={match} rules={rules} defs={defs.load.state === 'ready' ? defs.load.data : []} currency={store.currency} onMatch={setMatch} onRules={(next) => { setRuleBad(false); setRules(next); }} />
            {ruleBad ? <p className="notice error" role="alert">{tr('smart.invalid')}</p> : null}
          </>
        ) : null}
        <ErrorNotice error={details.error} />
        <button type="submit" className="primary" disabled={details.busy}>
          {tr('collections.save')}
        </button>
      </form>
      {kind === 'smart' ? null : (
      <fieldset className="field-set">
        <legend>{tr('collections.products')}</legend>
        <Loaded loader={products}>
          {(everyone) =>
            everyone.length === 0 ? (
              <p className="hint">{tr('collections.products.none')}</p>
            ) : (
              everyone.map((product) => <CheckField key={product.id} label={pick(lang, product.titleAr, product.titleEn)} checked={picked.has(product.id)} onChange={(on) => toggle(product.id, on)} />)
            )
          }
        </Loaded>
      </fieldset>
      )}
      <ErrorNotice error={members.error} />
      {kind === 'smart' ? null : (
        <button type="button" className="primary" disabled={members.busy} onClick={() => void saveMembers()}>
          {tr('collections.products.save')}
        </button>
      )}
      <Loaded loader={defs}>{(list) => <CollectionFields collectionId={collection.id} defs={list} onChanged={defs.reload} />}</Loaded>
    </section>
  );
}
