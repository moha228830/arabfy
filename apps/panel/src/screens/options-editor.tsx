// A product's options (spec 9.1): up to three, each a name and its values, every one said in Arabic and in
// English (the same position in both lists is one value). Saving options does not make variants: the
// variants panel does that from what is saved here.
import { useState, type ReactElement } from 'react';
import type { OptionDef, Product } from '../api/schemas.ts';
import { TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

const MOST_OPTIONS = 3;

interface Value {
  readonly ar: string;
  readonly en: string;
  /** The value's id as read; null for one added here. Sent back, it keeps the variants made of this value when it is renamed. */
  readonly id: string | null;
}
interface Draft {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly values: readonly Value[];
}

const blank = (): Draft => ({ nameAr: '', nameEn: '', values: [{ ar: '', en: '', id: null }] });
const draftsOf = (options: readonly OptionDef[]): readonly Draft[] =>
  options.map((o) => ({ nameAr: o.nameAr, nameEn: o.nameEn, values: o.valuesAr.map((ar, index) => ({ ar, en: o.valuesEn[index] ?? '', id: o.valueIds?.[index] ?? null })) }));

function both(ar: string, en: string): readonly [string, string] | undefined {
  const [a, e] = [ar.trim(), en.trim()];
  return a === '' && e === '' ? undefined : [a === '' ? e : a, e === '' ? a : e];
}

/** The options as the API takes them. A side left empty takes the other's words: a store with one language still has both lists. */
export function optionsOf(drafts: readonly Draft[]): readonly OptionDef[] | undefined {
  const out: OptionDef[] = [];
  for (const draft of drafts) {
    const name = both(draft.nameAr, draft.nameEn);
    const values = draft.values.flatMap((v) => {
      const pair = both(v.ar, v.en);
      return pair === undefined ? [] : [{ pair, id: v.id }];
    });
    if (name === undefined || values.length === 0 || values.length !== draft.values.length) return undefined;
    out.push({ nameAr: name[0], nameEn: name[1], valuesAr: values.map((v) => v.pair[0]), valuesEn: values.map((v) => v.pair[1]), valueIds: values.map((v) => v.id) });
  }
  return out;
}

export function OptionsEditor({ product, onSaved }: { readonly product: Product; readonly onSaved: (product: Product) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [drafts, setDrafts] = useState<readonly Draft[]>(() => draftsOf(product.options));
  const [invalid, setInvalid] = useState(false);
  const action = useAction();

  const change = (index: number, next: Draft): void => {
    setInvalid(false);
    setDrafts((was) => was.map((d, at) => (at === index ? next : d)));
  };

  async function save(): Promise<void> {
    const options = optionsOf(drafts);
    if (options === undefined) {
      setInvalid(true);
      return;
    }
    const saved = await action.run(() => api.products.setOptions(store.id, product.id, options));
    if (saved === undefined) return;
    notify(tr('options.saved'));
    setDrafts(draftsOf(saved.options));
    onSaved(saved);
  }

  return (
    <section className="card" aria-labelledby="options-title">
      <h2 id="options-title">{tr('options.title')}</h2>
      <p className="hint">{tr('options.hint')}</p>
      {drafts.length === 0 ? <p className="hint">{tr('options.empty')}</p> : null}
      {drafts.map((draft, index) => {
        const n = index + 1;
        return (
          <fieldset className="field-set" key={index}>
            <legend>{tr('options.group', { n })}</legend>
            <div className="field-pair">
              <TextField label={tr('options.name.ar')} value={draft.nameAr} onChange={(value) => change(index, { ...draft, nameAr: value })} lang="ar" dir="rtl" />
              <TextField label={tr('options.name.en')} value={draft.nameEn} onChange={(value) => change(index, { ...draft, nameEn: value })} lang="en" dir="ltr" />
            </div>
            {draft.values.map((value, at) => (
              <fieldset className="field-set" key={at}>
                <legend>{tr('options.value', { n: at + 1 })}</legend>
                <div className="field-pair">
                  <TextField label={tr('options.value.ar')} value={value.ar} onChange={(text) => change(index, { ...draft, values: draft.values.map((v, k) => (k === at ? { ...v, ar: text } : v)) })} lang="ar" dir="rtl" />
                  <TextField label={tr('options.value.en')} value={value.en} onChange={(text) => change(index, { ...draft, values: draft.values.map((v, k) => (k === at ? { ...v, en: text } : v)) })} lang="en" dir="ltr" />
                </div>
                {draft.values.length > 1 ? (
                  <button type="button" className="bordered danger" onClick={() => change(index, { ...draft, values: draft.values.filter((_, k) => k !== at) })}>
                    {tr('options.value.remove', { n: at + 1 })}
                  </button>
                ) : null}
              </fieldset>
            ))}
            <div className="row">
              <button type="button" className="bordered" onClick={() => change(index, { ...draft, values: [...draft.values, { ar: '', en: '', id: null }] })}>
                {tr('options.value.add')}
              </button>
              <button type="button" className="bordered danger" onClick={() => { setInvalid(false); setDrafts((was) => was.filter((_, at) => at !== index)); }}>
                {tr('options.remove', { n })}
              </button>
            </div>
          </fieldset>
        );
      })}
      {invalid ? (
        <p className="notice error" role="alert">
          {tr('options.invalid')}
        </p>
      ) : null}
      <ErrorNotice error={action.error} />
      <div className="row">
        <button type="button" className="bordered" disabled={drafts.length >= MOST_OPTIONS} onClick={() => { setInvalid(false); setDrafts((was) => [...was, blank()]); }}>
          {tr('options.add')}
        </button>
        <button type="button" className="primary" disabled={action.busy} onClick={() => void save()}>
          {tr('options.save')}
        </button>
      </div>
    </section>
  );
}
