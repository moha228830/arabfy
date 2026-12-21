// Defining a content type (spec 9.4): a handle, a name and the fields every entry holds. The form checks what
// the server checks, so a mistake is named beside the field before anything is sent.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { FieldInput, TypeBody } from '../api/api.ts';
import { FIELD_TYPES, ITEM_TYPES, type ContentType, type FieldDef } from '../api/schemas.ts';
import { named, pick, type Lang, type MessageKey } from '../lib/i18n.ts';
import { go } from '../lib/use-route.ts';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const HANDLE = /^[a-z][a-z0-9_]{0,62}$/u;

interface FieldDraft {
  readonly key: string;
  readonly type: string;
  readonly itemType: string;
  /** The handle of the type an entry reference points at; empty until one is chosen. */
  readonly refType: string;
  readonly labelAr: string;
  readonly labelEn: string;
  readonly required: boolean;
  readonly hidden: boolean;
}

const blankField = (): FieldDraft => ({ key: '', type: 'text', itemType: 'text', refType: '', labelAr: '', labelEn: '', required: false, hidden: false });
const draftOf = (field: FieldDef): FieldDraft => ({ key: field.key, type: field.type, itemType: field.itemType ?? 'text', refType: field.refType ?? '', labelAr: field.labelAr, labelEn: field.labelEn, required: field.required, hidden: field.hidden });

/** The first thing wrong with the definition, as the key of the sentence that says it. */
export function problemOf(handle: string | undefined, nameAr: string, nameEn: string, fields: readonly FieldDraft[]): MessageKey | undefined {
  if (handle !== undefined && !HANDLE.test(handle)) return 'type.invalid.handle';
  if (nameAr.trim() === '' && nameEn.trim() === '') return 'type.invalid.name';
  const seen = new Set<string>();
  for (const field of fields) {
    if (!HANDLE.test(field.key)) return 'type.invalid.key';
    if (seen.has(field.key)) return 'type.invalid.duplicate';
    seen.add(field.key);
    if (field.labelAr.trim() === '' && field.labelEn.trim() === '') return 'type.invalid.label';
    if (pointsAtEntry(field) && field.refType === '') return 'type.invalid.reftype';
  }
  return undefined;
}

/** Whether the field, or the items of the list it is, point at entries of another type. */
const pointsAtEntry = (field: FieldDraft): boolean => (field.type === 'list' ? field.itemType : field.type) === 'entry_ref';

const inputOf = (field: FieldDraft): FieldInput => ({
  key: field.key,
  type: field.type,
  ...(field.type === 'list' ? { itemType: field.itemType } : {}),
  ...(pointsAtEntry(field) ? { refType: field.refType } : {}),
  labelAr: field.labelAr.trim(),
  labelEn: field.labelEn.trim(),
  required: field.required,
  hidden: field.hidden,
});

interface Source {
  readonly type: ContentType | undefined;
  /** Every type of the store: what an entry reference may point at. */
  readonly known: readonly ContentType[];
}

/** The types a reference may point at: the store's own, the one being made (it may point at itself), and the one the field already names. */
function targets(known: readonly ContentType[], own: string, current: string, lang: Lang): readonly { readonly handle: string; readonly name: string }[] {
  const listed = known.map((type) => ({ handle: type.handle, name: pick(lang, type.nameAr, type.nameEn) || type.handle }));
  const extra = [own, current].filter((handle, at, all) => handle !== '' && HANDLE.test(handle) && !listed.some((n) => n.handle === handle) && all.indexOf(handle) === at);
  return [...listed, ...extra.map((handle) => ({ handle, name: handle }))];
}

export function TypeScreen({ handle }: { readonly handle: string | undefined }): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const source = useLoad<Source>(async () => {
    const [type, known] = await Promise.all([handle === undefined ? Promise.resolve(undefined) : api.content.type(store.id, handle), api.content.types(store.id)]);
    return { type, known };
  }, `${store.id}|${handle ?? ''}`);
  return (
    <Loaded loader={source}>
      {({ type, known }) => (
        <>
          <PageHead title={type === undefined ? tr('type.new.title') : tr('type.edit.title', { name: pick(lang, type.nameAr, type.nameEn) })} />
          <TypeForm type={type} known={known} />
        </>
      )}
    </Loaded>
  );
}

function TypeForm({ type, known }: { readonly type: ContentType | undefined; readonly known: readonly ContentType[] }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const [handle, setHandle] = useState(type?.handle ?? '');
  const [nameAr, setNameAr] = useState(type?.nameAr ?? '');
  const [nameEn, setNameEn] = useState(type?.nameEn ?? '');
  const [fields, setFields] = useState<readonly FieldDraft[]>(() => (type?.fields ?? []).map(draftOf));
  const [problem, setProblem] = useState<MessageKey | undefined>(undefined);
  const action = useAction();
  const confirm = useConfirm();
  const change = (index: number, patch: Partial<FieldDraft>): void => {
    setProblem(undefined);
    setFields((was) => was.map((field, at) => (at === index ? { ...field, ...patch } : field)));
  };
  const move = (index: number, by: number): void =>
    setFields((was) => {
      const next = [...was];
      const [taken] = next.splice(index, 1);
      if (taken !== undefined) next.splice(index + by, 0, taken);
      return next;
    });

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const wrong = problemOf(type === undefined ? handle : undefined, nameAr, nameEn, fields);
    if (wrong !== undefined) {
      setProblem(wrong);
      return;
    }
    const body: TypeBody = { nameAr: nameAr.trim(), nameEn: nameEn.trim(), fields: fields.map(inputOf) };
    const saved = await action.run(() => (type === undefined ? api.content.createType(store.id, { ...body, handle }) : api.content.updateType(store.id, type.handle, body)));
    if (saved === undefined) return;
    notify(tr('type.saved'));
    go({ screen: 'entries', storeId: store.id, handle: saved.handle });
  }

  async function remove(): Promise<void> {
    if (type === undefined || !(await confirm.ask(tr('type.delete.confirm')))) return;
    const done = await action.run(async () => { await api.content.deleteType(store.id, type.handle); return true; });
    if (done === undefined) return;
    notify(tr('type.deleted'));
    go({ screen: 'content', storeId: store.id });
  }

  return (
    <form className="card" aria-label={tr('type.form')} onSubmit={(event) => void submit(event)} noValidate>
      {confirm.dialog}
      {type === undefined ? (
        <TextField label={tr('type.handle')} hint={tr('type.handle.hint')} value={handle} onChange={(value) => { setHandle(value); setProblem(undefined); }} dir="ltr" required />
      ) : (
        <p>
          <strong>{pick(lang, type.nameAr, type.nameEn)}</strong> <span dir="ltr">{type.handle}</span>
        </p>
      )}
      <div className="field-pair">
        <TextField label={tr('type.name.ar')} value={nameAr} onChange={(value) => { setNameAr(value); setProblem(undefined); }} lang="ar" dir="rtl" />
        <TextField label={tr('type.name.en')} value={nameEn} onChange={(value) => { setNameEn(value); setProblem(undefined); }} lang="en" dir="ltr" />
      </div>
      <h2>{tr('type.fields')}</h2>
      {fields.length === 0 ? <p className="hint">{tr('type.fields.empty')}</p> : null}
      {fields.map((field, index) => {
        const n = index + 1;
        return (
          <fieldset className="field-set" key={index}>
            <legend>{tr('type.field.group', { n })}</legend>
            <div className="field-pair">
              <TextField label={tr('type.field.key')} value={field.key} onChange={(value) => change(index, { key: value })} dir="ltr" />
              <SelectField label={tr('type.field.type')} value={field.type} onChange={(value) => change(index, { type: value })}>
                {FIELD_TYPES.map((kind) => (
                  <option key={kind} value={kind}>
                    {named(lang, 'fieldtype.', kind)}
                  </option>
                ))}
              </SelectField>
            </div>
            {field.type === 'list' ? (
              <SelectField label={tr('type.field.itemType')} value={field.itemType} onChange={(value) => change(index, { itemType: value })}>
                {ITEM_TYPES.map((kind) => (
                  <option key={kind} value={kind}>
                    {named(lang, 'fieldtype.', kind)}
                  </option>
                ))}
              </SelectField>
            ) : null}
            {pointsAtEntry(field) ? (
              <SelectField label={tr('type.field.refType')} value={field.refType} onChange={(value) => change(index, { refType: value })}>
                <option value="">{tr('type.field.refType.none')}</option>
                {targets(known, handle, field.refType, lang).map((target) => (
                  <option key={target.handle} value={target.handle}>
                    {target.name}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <div className="field-pair">
              <TextField label={tr('type.field.label.ar')} value={field.labelAr} onChange={(value) => change(index, { labelAr: value })} lang="ar" dir="rtl" />
              <TextField label={tr('type.field.label.en')} value={field.labelEn} onChange={(value) => change(index, { labelEn: value })} lang="en" dir="ltr" />
            </div>
            <CheckField label={tr('type.field.required')} checked={field.required} onChange={(checked) => change(index, { required: checked })} />
            <CheckField label={tr('type.field.hidden')} checked={field.hidden} onChange={(checked) => change(index, { hidden: checked })} />
            <div className="row">
              <button type="button" className="bordered" disabled={index === 0} onClick={() => move(index, -1)}>
                {tr('type.field.up', { n })}
              </button>
              <button type="button" className="bordered" disabled={index === fields.length - 1} onClick={() => move(index, 1)}>
                {tr('type.field.down', { n })}
              </button>
              <button type="button" className="bordered danger" onClick={() => setFields((was) => was.filter((_, at) => at !== index))}>
                {tr('type.field.remove', { n })}
              </button>
            </div>
          </fieldset>
        );
      })}
      <button type="button" className="bordered" onClick={() => { setProblem(undefined); setFields((was) => [...was, blankField()]); }}>
        {tr('type.field.add')}
      </button>
      {problem === undefined ? null : (
        <p className="notice error" role="alert">
          {tr(problem)}
        </p>
      )}
      <ErrorNotice error={action.error} />
      <div className="row">
        <button type="submit" className="primary" disabled={action.busy}>
          {tr('type.save')}
        </button>
        {type === undefined ? null : (
          <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove()}>
            {tr('type.delete')}
          </button>
        )}
      </div>
    </form>
  );
}
