// The custom fields of a collection (spec 18.5): what each product in it can say about itself beyond its text, with a type
// that decides how the value is checked. A filterable field becomes a filter on the collection's page in the store.
import { useState, type ReactElement } from 'react';
import type { FieldDef } from '../api/catalog-schemas.ts';
import { FIELD_TYPES } from '../api/catalog-schemas.ts';
import { choicesText, parseChoices } from '../lib/catalog-forms.ts';
import { pick } from '../lib/i18n.ts';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

export function CollectionFields({ collectionId, defs, onChanged }: { readonly collectionId: string; readonly defs: readonly FieldDef[]; readonly onChanged: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const confirm = useConfirm();
  const [key, setKey] = useState('');
  const [ar, setAr] = useState('');
  const [en, setEn] = useState('');
  const [type, setType] = useState<string>('text');
  const [choices, setChoices] = useState('');
  const [filterable, setFilterable] = useState(false);
  const [bad, setBad] = useState(false);
  const add = useAction();
  const remove = useAction();
  const mine = defs.filter((d) => d.collectionId === collectionId);

  async function create(): Promise<void> {
    const list = type === 'choice' ? parseChoices(choices) : [];
    if (!/^[a-z][a-z0-9_]{0,39}$/u.test(key) || (ar.trim() === '' && en.trim() === '') || list === undefined || (type === 'choice' && list.length === 0)) { setBad(true); return; }
    const made = await add.run(() => api.fields.create(store.id, collectionId, { key, nameAr: ar.trim(), nameEn: en.trim(), type, ...(type === 'choice' ? { choices: list } : {}), filterable }));
    if (made === undefined) return;
    notify(tr('defs.added'));
    setKey('');
    setAr('');
    setEn('');
    setChoices('');
    setFilterable(false);
    onChanged();
  }

  async function drop(def: FieldDef): Promise<void> {
    if (!(await confirm.ask(tr('defs.remove.confirm'), tr('defs.remove', { name: pick(lang, def.nameAr, def.nameEn) })))) return;
    const done = await remove.run(() => api.fields.remove(store.id, def.id).then(() => true));
    if (done === undefined) return;
    notify(tr('defs.removed'));
    onChanged();
  }

  return (
    <fieldset className="field-set" aria-label={tr('defs.title')}>
      {confirm.dialog}
      <legend>{tr('defs.title')}</legend>
      <p className="hint">{tr('defs.hint')}</p>
      {mine.length === 0 ? <p className="hint">{tr('defs.none')}</p> : null}
      {mine.map((def) => (
        <div className="row" key={def.id}>
          <span>
            {pick(lang, def.nameAr, def.nameEn)} <code dir="ltr">{def.key}</code> · {tr(`defs.type.${def.type}`)}
            {def.filterable ? ` · ${tr('defs.filterable')}` : ''}
          </span>
          <button type="button" className="bordered danger" disabled={remove.busy} onClick={() => void drop(def)}>
            {tr('defs.remove', { name: pick(lang, def.nameAr, def.nameEn) })}
          </button>
        </div>
      ))}
      <div className="field-pair">
        <TextField label={tr('defs.key')} value={key} onChange={(v) => { setKey(v); setBad(false); }} dir="ltr" />
        <SelectField label={tr('defs.type')} value={type} onChange={setType}>
          {FIELD_TYPES.map((t) => (
            <option key={t} value={t}>
              {tr(`defs.type.${t}`)}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="field-pair">
        <TextField label={tr('defs.name.ar')} value={ar} onChange={(v) => { setAr(v); setBad(false); }} lang="ar" dir="rtl" />
        <TextField label={tr('defs.name.en')} value={en} onChange={(v) => { setEn(v); setBad(false); }} lang="en" dir="ltr" />
      </div>
      {type === 'choice' ? <TextField label={tr('defs.choices')} value={choices} onChange={(v) => { setChoices(v); setBad(false); }} multiline dir="ltr" placeholder={choicesText([{ value: 'red', ar: 'أحمر', en: 'Red' }])} /> : null}
      <CheckField label={tr('defs.filterable')} checked={filterable} onChange={setFilterable} />
      {bad ? (
        <p className="notice error" role="alert">
          {tr('defs.invalid')}
        </p>
      ) : null}
      <ErrorNotice error={add.error} />
      <ErrorNotice error={remove.error} />
      <button type="button" className="primary" disabled={add.busy} onClick={() => void create()}>
        {tr('defs.add')}
      </button>
    </fieldset>
  );
}
