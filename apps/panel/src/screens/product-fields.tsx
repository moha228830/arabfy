// The values of the custom fields a product has by being in collections that define them (spec 18.5). The type of a
// field decides the control: text, a number, yes or no, a pick from the list, a day. An empty box clears the value.
import { useState, type ReactElement } from 'react';
import type { Collection, Product } from '../api/schemas.ts';
import type { FieldDef, FieldValue } from '../api/catalog-schemas.ts';
import { pick } from '../lib/i18n.ts';
import { SelectField, TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

interface Data {
  readonly defs: readonly FieldDef[];
  readonly values: readonly FieldValue[];
}

export function ProductFields({ product }: { readonly product: Product }): ReactElement | null {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad<Data>(async () => {
    const [collections, defs, values] = await Promise.all([api.collections.list(store.id), api.fields.defs(store.id), api.fields.values(store.id, product.id)]);
    const mine = new Set(collections.filter((c: Collection) => c.productIds.includes(product.id)).map((c) => c.id));
    return { defs: defs.filter((d) => mine.has(d.collectionId)), values };
  }, `${store.id}|${product.id}`);
  return (
    <section className="card" aria-labelledby="fields-title">
      <h2 id="fields-title">{tr('fields.title')}</h2>
      <p className="hint">{tr('fields.hint')}</p>
      <Loaded loader={loader}>{(data) => (data.defs.length === 0 ? <p className="hint">{tr('fields.none')}</p> : <Editor product={product} data={data} />)}</Loaded>
    </section>
  );
}

const textOf = (value: FieldValue | undefined): string => (value === undefined ? '' : typeof value.value === 'boolean' ? (value.value ? 'yes' : 'no') : value.value);

function Editor({ product, data }: { readonly product: Product; readonly data: Data }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const [boxes, setBoxes] = useState<Readonly<Record<string, string>>>(() => Object.fromEntries(data.defs.map((d) => [d.id, textOf(data.values.find((v) => v.defId === d.id))])));
  const [bad, setBad] = useState(false);
  const action = useAction();
  const set = (id: string, value: string): void => {
    setBad(false);
    setBoxes((was) => ({ ...was, [id]: value }));
  };

  async function save(): Promise<void> {
    const values: { defId: string; value: string | number | boolean | null }[] = [];
    for (const def of data.defs) {
      const raw = (boxes[def.id] ?? '').trim();
      const had = data.values.some((v) => v.defId === def.id);
      if (raw === '') {
        if (had) values.push({ defId: def.id, value: null });
      } else if (def.type === 'boolean') values.push({ defId: def.id, value: raw === 'yes' });
      else if (def.type === 'number' && !/^-?\d{1,24}(?:\.\d{1,6})?$/u.test(raw)) { setBad(true); return; }
      else values.push({ defId: def.id, value: raw });
    }
    if (values.length === 0) return;
    const saved = await action.run(() => api.fields.setValues(store.id, product.id, values));
    if (saved === undefined) return;
    notify(tr('fields.saved'));
  }

  return (
    <>
      {data.defs.map((def) => {
        const label = pick(lang, def.nameAr, def.nameEn);
        const value = boxes[def.id] ?? '';
        if (def.type === 'boolean') {
          return (
            <SelectField key={def.id} label={label} value={value} onChange={(v) => set(def.id, v)}>
              <option value="">{tr('fields.unset')}</option>
              <option value="yes">{tr('fields.yes')}</option>
              <option value="no">{tr('fields.no')}</option>
            </SelectField>
          );
        }
        if (def.type === 'choice') {
          return (
            <SelectField key={def.id} label={label} value={value} onChange={(v) => set(def.id, v)}>
              <option value="">{tr('fields.unset')}</option>
              {def.choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {pick(lang, c.ar, c.en)}
                </option>
              ))}
            </SelectField>
          );
        }
        return <TextField key={def.id} label={label} value={value} onChange={(v) => set(def.id, v)} type={def.type === 'date' ? 'date' : 'text'} dir={def.type === 'text' ? undefined : 'ltr'} inputMode={def.type === 'number' ? 'decimal' : undefined} />;
      })}
      {bad ? (
        <p className="notice error" role="alert">
          {tr('fields.invalid')}
        </p>
      ) : null}
      <ErrorNotice error={action.error} />
      <div className="row end">
        <button type="button" className="primary" disabled={action.busy} onClick={() => void save()}>
          {action.busy ? tr('state.saving') : tr('fields.save')}
        </button>
      </div>
    </>
  );
}
