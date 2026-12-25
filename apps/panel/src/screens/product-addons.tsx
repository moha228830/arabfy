// The add-ons of a product (spec 18.5): groups of options a shopper picks from when ordering, each with the least and the
// most choices, in both languages, with the price each option adds. Sent whole; an id kept keeps the choices of carts that hold it.
import { useState, type ReactElement } from 'react';
import type { Product } from '../api/schemas.ts';
import type { AddonGroup } from '../api/catalog-schemas.ts';
import { checkGroups, draftOfGroup, type GroupDraft } from '../lib/catalog-forms.ts';
import { digitsOf } from '../lib/money.ts';
import { TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const NEW_OPTION = { id: null, nameAr: '', nameEn: '', price: '0' } as const;
const NEW_GROUP: GroupDraft = { id: null, nameAr: '', nameEn: '', min: '0', max: '1', options: [NEW_OPTION] };

export function ProductAddons({ product }: { readonly product: Product }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad<readonly AddonGroup[]>(() => api.addons.get(store.id, product.id), `${store.id}|${product.id}`);
  return (
    <section className="card" aria-labelledby="addons-title">
      <h2 id="addons-title">{tr('addons.title')}</h2>
      <p className="hint">{tr('addons.hint')}</p>
      <Loaded loader={loader}>{(groups) => <Editor product={product} groups={groups} />}</Loaded>
    </section>
  );
}

function Editor({ product, groups }: { readonly product: Product; readonly groups: readonly AddonGroup[] }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const digits = digitsOf(product.currency);
  const [drafts, setDrafts] = useState<readonly GroupDraft[]>(() => groups.map((g) => draftOfGroup(g, digits)));
  const [problem, setProblem] = useState<'price' | 'choices' | undefined>(undefined);
  const action = useAction();
  const change = (next: readonly GroupDraft[]): void => {
    setProblem(undefined);
    setDrafts(next);
  };
  const edit = (index: number, patch: Partial<GroupDraft>): void => change(drafts.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  const editOption = (index: number, option: number, patch: Partial<GroupDraft['options'][number]>): void =>
    edit(index, { options: (drafts[index]?.options ?? []).map((o, i) => (i === option ? { ...o, ...patch } : o)) });

  async function save(): Promise<void> {
    const checked = checkGroups(drafts, digits);
    if (!checked.ok) { setProblem(checked.why); return; }
    const saved = await action.run(() => api.addons.set(store.id, product.id, checked.groups));
    if (saved === undefined) return;
    notify(tr('addons.saved'));
    setDrafts(saved.map((g) => draftOfGroup(g, digits)));
  }

  const gaps = { currency: product.currency };
  return (
    <>
      {drafts.length === 0 ? <Empty hint={tr('addons.empty')} /> : null}
      {drafts.map((group, index) => (
        <fieldset key={group.id ?? `new-${String(index)}`} className="field-set" aria-label={tr('addons.group', { n: index + 1 })}>
          <legend>{tr('addons.group', { n: index + 1 })}</legend>
          <div className="field-pair">
            <TextField label={tr('addons.name.ar')} value={group.nameAr} onChange={(nameAr) => edit(index, { nameAr })} lang="ar" dir="rtl" />
            <TextField label={tr('addons.name.en')} value={group.nameEn} onChange={(nameEn) => edit(index, { nameEn })} lang="en" dir="ltr" />
          </div>
          <div className="field-pair">
            <TextField label={tr('addons.min')} value={group.min} onChange={(min) => edit(index, { min })} dir="ltr" inputMode="numeric" hint={tr(Number(group.min) >= 1 ? 'addons.required' : 'addons.optional')} />
            <TextField label={tr('addons.max')} value={group.max} onChange={(max) => edit(index, { max })} dir="ltr" inputMode="numeric" />
          </div>
          {group.options.map((option, at) => (
            <div className="field-pair" key={option.id ?? `new-${String(at)}`}>
              <TextField label={tr('addons.option.ar', { n: at + 1 })} value={option.nameAr} onChange={(nameAr) => editOption(index, at, { nameAr })} lang="ar" dir="rtl" />
              <TextField label={tr('addons.option.en', { n: at + 1 })} value={option.nameEn} onChange={(nameEn) => editOption(index, at, { nameEn })} lang="en" dir="ltr" />
              <TextField label={tr('addons.option.price', { n: at + 1, ...gaps })} value={option.price} onChange={(price) => editOption(index, at, { price })} dir="ltr" inputMode="decimal" />
              <button type="button" className="bordered danger" onClick={() => edit(index, { options: group.options.filter((_, i) => i !== at) })}>
                {tr('addons.option.remove', { n: at + 1 })}
              </button>
            </div>
          ))}
          <div className="row">
            <button type="button" className="bordered" onClick={() => edit(index, { options: [...group.options, NEW_OPTION] })}>
              {tr('addons.option.add')}
            </button>
            <button type="button" className="bordered danger" onClick={() => change(drafts.filter((_, i) => i !== index))}>
              {tr('addons.remove')}
            </button>
          </div>
        </fieldset>
      ))}
      {problem === undefined ? null : (
        <p className="notice error" role="alert">
          {tr(problem === 'price' ? 'addons.invalid.price' : 'addons.invalid.choices')}
        </p>
      )}
      <ErrorNotice error={action.error} />
      <div className="row">
        <button type="button" className="bordered" onClick={() => change([...drafts, NEW_GROUP])}>
          {tr('addons.add')}
        </button>
        <button type="button" className="primary" disabled={action.busy} onClick={() => void save()}>
          {action.busy ? tr('state.saving') : tr('addons.save')}
        </button>
      </div>
    </>
  );
}
