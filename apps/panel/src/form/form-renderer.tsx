// The generated form (CNT-1, spec 9.4): one control per field of the description the API sent, each with
// its label, its error and its hint tied to it by id. No code is written per content type: the widget the
// description names picks the control. What the merchant typed is only ever set as a value, never as markup.
import type { ReactElement } from 'react';
import type { FormDescription } from '../api/schemas.ts';
import { assertNever } from '../lib/never.ts';
import { named, pick, t, type Lang } from '../lib/i18n.ts';
import { emptyValue, itemSpecOf, kindOf, specOf, type ControlSpec, type FormErrors, type FormValues, type UiValue } from './form-model.ts';

export interface RefChoice {
  readonly value: string;
  readonly label: string;
}
export interface MediaChoice {
  readonly id: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly name: string;
}
/** The entries of one content type, as far as they were loaded; `found` is false when the type is gone. */
export interface EntryChoices {
  readonly found: boolean;
  readonly total: number;
  readonly choices: readonly RefChoice[];
}
/** What the pickers offer: the store's products and collections, its media library, and the entries of each type a field points at. */
export interface FormRefs {
  readonly products: readonly RefChoice[];
  readonly collections: readonly RefChoice[];
  readonly media: readonly MediaChoice[];
  readonly entries: Readonly<Record<string, EntryChoices>>;
}

export interface FormFieldsProps {
  readonly form: FormDescription;
  readonly lang: Lang;
  readonly values: FormValues;
  readonly errors: FormErrors;
  readonly refs: FormRefs;
  readonly onChange: (next: FormValues) => void;
  /** Keeps the ids of two forms on one page apart. */
  readonly idPrefix: string;
}

interface ControlProps {
  readonly spec: ControlSpec;
  readonly value: UiValue;
  readonly label: string;
  readonly path: string;
  readonly errors: FormErrors;
  readonly lang: Lang;
  readonly refs: FormRefs;
  readonly idPrefix: string;
  readonly onChange: (next: UiValue) => void;
}

const idOf = (prefix: string, path: string, suffix = ''): string => `${prefix}-${path.replaceAll('.', '-')}${suffix}`;

function Star({ required }: { readonly required: boolean }): ReactElement | null {
  return required ? <span className="req" aria-hidden="true"> *</span> : null;
}

function ErrorLine({ id, code, lang }: { readonly id: string; readonly code: string | undefined; readonly lang: Lang }): ReactElement | null {
  return code === undefined ? null : (
    <p className="field-error" id={id} role="alert">
      {named(lang, 'form.error.', code)}
    </p>
  );
}

/** What a screen reader needs on a control: that it is required, that it is wrong, and which lines explain it. */
interface A11y {
  readonly 'aria-required'?: true;
  readonly 'aria-invalid'?: true;
  readonly 'aria-describedby'?: string;
}

function a11y(required: boolean, error: { readonly code: string | undefined; readonly id: string }, ...hints: readonly (string | undefined)[]): A11y {
  const ids = [...hints, error.code === undefined ? undefined : error.id].filter((id) => id !== undefined);
  return { ...(required ? { 'aria-required': true as const } : {}), ...(error.code === undefined ? {} : { 'aria-invalid': true as const }), ...(ids.length === 0 ? {} : { 'aria-describedby': ids.join(' ') }) };
}

function BilingualControl({ spec, value, label, path, errors, lang, idPrefix, onChange }: ControlProps & { readonly value: Extract<UiValue, { kind: 'bilingual' }> }): ReactElement {
  const code = errors[path];
  const errorId = idOf(idPrefix, path, '-error');
  const multiline = spec.widget === 'rich_text' || spec.widget === 'textarea';
  const side = (which: 'ar' | 'en'): ReactElement => {
    const id = idOf(idPrefix, path, `-${which}`);
    const shared = {
      id,
      lang: which,
      dir: which === 'ar' ? 'rtl' : 'ltr',
      value: value[which],
      ...a11y(spec.required, { code, id: errorId }),
      onChange: (event: { readonly target: { readonly value: string } }) => onChange({ ...value, [which]: event.target.value }),
    } as const;
    return (
      <div className="field-half">
        <label htmlFor={id}>{t(lang, which === 'ar' ? 'form.lang.ar' : 'form.lang.en')}</label>
        {multiline ? <textarea rows={4} {...shared} /> : <input type="text" {...shared} />}
      </div>
    );
  };
  return (
    <fieldset className="field-set" data-field={path}>
      <legend>
        {label}
        <Star required={spec.required} />
      </legend>
      <div className="field-pair">
        {side('ar')}
        {side('en')}
      </div>
      <ErrorLine id={errorId} code={code} lang={lang} />
    </fieldset>
  );
}

function Choice({ choices, current, none, id, extra, onPick }: { readonly choices: readonly RefChoice[]; readonly current: string; readonly none: string; readonly id: string; readonly extra: A11y; readonly onPick: (value: string) => void }): ReactElement {
  const known = current === '' || choices.some((choice) => choice.value === current);
  return (
    <select id={id} value={current} onChange={(event) => onPick(event.target.value)} {...extra}>
      <option value="">{none}</option>
      {known ? null : <option value={current}>{current}</option>}
      {choices.map((choice) => (
        <option key={choice.value} value={choice.value}>
          {choice.label}
        </option>
      ))}
    </select>
  );
}

/** The entries a reference field may point at: the type it names, and what was loaded of that type. */
interface EntryTarget {
  readonly type: string | undefined;
  readonly entries: EntryChoices;
}

function entryTargetOf(spec: ControlSpec, refs: FormRefs): EntryTarget {
  const type = spec.validation.refType;
  return { type, entries: (type === undefined ? undefined : refs.entries[type]) ?? { found: false, total: 0, choices: [] } };
}

/** What the picker says besides its choices: that the field has no target, that the target is gone, or that the list is cut short. */
function entryHint(target: EntryTarget, lang: Lang): string | undefined {
  if (target.type === undefined) return t(lang, 'form.entry.notype');
  if (!target.entries.found) return t(lang, 'form.entry.missing', { type: target.type });
  if (target.entries.total > target.entries.choices.length) return t(lang, 'form.entry.truncated', { shown: target.entries.choices.length, total: target.entries.total });
  return undefined;
}

function ImageControl({ value, label, path, errors, lang, refs, idPrefix, spec, onChange }: ControlProps & { readonly value: Extract<UiValue, { kind: 'image' }> }): ReactElement {
  const code = errors[path];
  const selectId = idOf(idPrefix, path);
  const errorId = idOf(idPrefix, path, '-error');
  const chosen = refs.media.find((item) => item.url === value.src);
  const choices = refs.media.map((item) => ({ value: item.url, label: item.name }));
  const choose = (url: string): void => {
    const found = refs.media.find((item) => item.url === url);
    onChange(found === undefined ? { ...value, src: '', width: 0, height: 0 } : { ...value, src: found.url, width: found.width, height: found.height });
  };
  const extra = a11y(spec.required, { code, id: errorId });
  return (
    <div className="field" data-field={path}>
      <label htmlFor={selectId}>
        {label}
        <Star required={spec.required} />
      </label>
      <Choice choices={choices} current={value.src} none={t(lang, 'form.image.none')} id={selectId} extra={extra} onPick={choose} />
      {refs.media.length === 0 ? <p className="hint">{t(lang, 'form.image.empty')}</p> : null}
      {value.src === '' ? null : <img className="thumb" src={value.src} alt={chosen?.name ?? ''} width={64} height={64} />}
      {(['ar', 'en'] as const).map((which) => {
        const id = idOf(idPrefix, path, `-alt-${which}`);
        return (
          <div className="field-half" key={which}>
            <label htmlFor={id}>{t(lang, which === 'ar' ? 'form.image.alt.ar' : 'form.image.alt.en')}</label>
            <input id={id} type="text" lang={which} dir={which === 'ar' ? 'rtl' : 'ltr'} value={which === 'ar' ? value.altAr : value.altEn} onChange={(event) => onChange(which === 'ar' ? { ...value, altAr: event.target.value } : { ...value, altEn: event.target.value })} />
          </div>
        );
      })}
      <ErrorLine id={errorId} code={code} lang={lang} />
    </div>
  );
}

function SimpleControl({ spec, value, label, path, errors, lang, refs, idPrefix, onChange }: ControlProps & { readonly value: Extract<UiValue, { kind: 'text' }> }): ReactElement {
  const code = errors[path];
  const id = idOf(idPrefix, path);
  const errorId = idOf(idPrefix, path, '-error');
  const hintId = idOf(idPrefix, path, '-hint');
  const target = spec.widget === 'entry_picker' ? entryTargetOf(spec, refs) : undefined;
  const hint = target === undefined ? undefined : entryHint(target, lang);
  const extra = a11y(spec.required, { code, id: errorId }, hint === undefined ? undefined : hintId);
  const set = (text: string): void => onChange({ kind: 'text', value: text });
  let control: ReactElement;
  switch (spec.widget) {
    case 'product_picker':
      control = <Choice choices={refs.products} current={value.value} none={t(lang, 'form.picker.none')} id={id} extra={extra} onPick={set} />;
      break;
    case 'collection_picker':
      control = <Choice choices={refs.collections} current={value.value} none={t(lang, 'form.picker.none')} id={id} extra={extra} onPick={set} />;
      break;
    case 'date':
      control = <input id={id} type="date" dir="ltr" value={value.value} onChange={(event) => set(event.target.value)} {...extra} />;
      break;
    case 'url':
      control = <input id={id} type="url" dir="ltr" inputMode="url" value={value.value} onChange={(event) => set(event.target.value)} {...extra} />;
      break;
    case 'number':
    case 'money':
      control = <input id={id} type="text" dir="ltr" inputMode="decimal" value={value.value} onChange={(event) => set(event.target.value)} {...extra} />;
      break;
    case 'text':
    case 'textarea':
    case 'rich_text':
    case 'entry_picker':
      control = <Choice choices={target?.entries.choices ?? []} current={value.value} none={t(lang, 'form.picker.none')} id={id} extra={extra} onPick={set} />;
      break;
    case 'checkbox':
    case 'image':
    case 'list':
      control = <input id={id} type="text" dir="ltr" value={value.value} onChange={(event) => set(event.target.value)} {...extra} />;
  }
  return (
    <div className="field" data-field={path}>
      <label htmlFor={id}>
        {label}
        <Star required={spec.required} />
      </label>
      {control}
      {hint === undefined ? null : (
        <p className="hint" id={hintId}>
          {hint}
        </p>
      )}
      <ErrorLine id={errorId} code={code} lang={lang} />
    </div>
  );
}

function ListControl(props: ControlProps & { readonly value: Extract<UiValue, { kind: 'list' }> }): ReactElement {
  const { spec, value, label, path, errors, lang, idPrefix, onChange } = props;
  const code = errors[path];
  const errorId = idOf(idPrefix, path, '-error');
  const limit = spec.validation.maxItems;
  const full = limit !== undefined && value.items.length >= limit;
  const itemSpec = itemSpecOf(spec);
  const setItems = (items: readonly UiValue[]): void => onChange({ kind: 'list', items });
  return (
    <fieldset className="field-set" data-field={path}>
      <legend>
        {label}
        <Star required={spec.required} />
      </legend>
      {value.items.map((item, index) => {
        const name = t(lang, 'form.list.item', { n: index + 1 });
        return (
          <div className="list-item" key={index}>
            <Control {...props} spec={itemSpec} value={item} label={name} path={`${path}.${String(index)}`} onChange={(next) => setItems(value.items.map((old, at) => (at === index ? next : old)))} />
            <button type="button" className="bordered" data-action="remove-item" aria-label={t(lang, 'form.list.remove', { n: index + 1 })} onClick={() => setItems(value.items.filter((_, at) => at !== index))}>
              ×
            </button>
          </div>
        );
      })}
      <div className="row">
        <button type="button" className="bordered" data-action="add-item" disabled={full} onClick={() => setItems([...value.items, emptyValue(itemSpec)])}>
          {t(lang, 'form.list.add')}
        </button>
        {full ? <span className="hint">{t(lang, 'form.list.limit')}</span> : null}
      </div>
      <ErrorLine id={errorId} code={code} lang={lang} />
    </fieldset>
  );
}

function Control(props: ControlProps): ReactElement | null {
  const { spec, value, label, path, idPrefix, onChange } = props;
  switch (value.kind) {
    case 'bilingual':
      return <BilingualControl {...props} value={value} />;
    case 'bool': {
      const id = idOf(idPrefix, path);
      return (
        <div className="field field-check" data-field={path}>
          <input id={id} type="checkbox" checked={value.value} onChange={(event) => onChange({ kind: 'bool', value: event.target.checked })} />
          <label htmlFor={id}>{label}</label>
        </div>
      );
    }
    case 'image':
      return <ImageControl {...props} value={value} />;
    case 'list':
      return <ListControl {...props} value={value} />;
    case 'text':
      return kindOf(spec.widget) === 'text' ? <SimpleControl {...props} value={value} /> : null;
  }
  return assertNever(value);
}

export function FormFields({ form, lang, values, errors, refs, onChange, idPrefix }: FormFieldsProps): ReactElement {
  return (
    <>
      {form.fields.map((field) => {
        const spec = specOf(field);
        return (
          <Control
            key={field.key}
            spec={spec}
            value={values[field.key] ?? emptyValue(spec)}
            label={pick(lang, field.label.ar, field.label.en)}
            path={field.key}
            errors={errors}
            lang={lang}
            refs={refs}
            idPrefix={idPrefix}
            onChange={(next) => onChange({ ...values, [field.key]: next })}
          />
        );
      })}
    </>
  );
}
