// The entries of one content type (spec 9.4) and the form that makes or changes one. The form is not written
// per type: it is drawn from the description the API sends for the type (CNT-1), by form/form-renderer.tsx.
import { useState, type FormEvent, type ReactElement } from 'react';
import { ApiError } from '../api/http.ts';
import type { Api } from '../api/api.ts';
import type { Entry, FormDescription } from '../api/schemas.ts';
import { ENTRY_STATUSES } from '../api/schemas.ts';
import { FormFields, type EntryChoices, type FormRefs } from '../form/form-renderer.tsx';
import { initialValues, toPayload, validateForm, type FormErrors, type FormValues } from '../form/form-model.ts';
import { named, pick, type Lang } from '../lib/i18n.ts';
import { digitsOf } from '../lib/money.ts';
import { firstPages } from '../lib/paging.ts';
import { loadProducts } from '../lib/products.ts';
import { hashOf } from '../lib/router.ts';
import { go } from '../lib/use-route.ts';
import { SelectField, TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded, PageHead, StatusPill } from '../ui/parts.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';


/** What names an entry in a list: the first text it holds, in the language of the panel. */
function titleOf(lang: 'ar' | 'en', form: FormDescription, entry: Entry): string | undefined {
  for (const field of form.fields) {
    const value = entry.values[field.key];
    if (field.type === 'text' && typeof value === 'object' && value !== null) {
      const text = lang === 'ar' ? Reflect.get(value, 'ar') : Reflect.get(value, 'en');
      const other = lang === 'ar' ? Reflect.get(value, 'en') : Reflect.get(value, 'ar');
      for (const candidate of [text, other]) if (typeof candidate === 'string' && candidate.trim() !== '') return candidate;
    }
  }
  return undefined;
}

/** The types the entry reference fields of a form point at, each once. */
function targetsOf(form: FormDescription): readonly string[] {
  const types = form.fields.flatMap((field) => [field.validation.refType, field.item?.validation.refType]);
  return [...new Set(types.filter((type) => type !== undefined))];
}

const PICKER_PAGES = 5;

/** The entries of each target type, labelled with the first text each holds; a type that is gone is `found: false`. */
async function entryChoices(api: Api, storeId: string, types: readonly string[], lang: Lang): Promise<Readonly<Record<string, EntryChoices>>> {
  const loaded = await Promise.all(
    types.map(async (type): Promise<readonly [string, EntryChoices]> => {
      try {
        const [form, page] = await Promise.all([api.content.form(storeId, type), firstPages(PICKER_PAGES, (at, pageSize) => api.content.entries(storeId, type, { page: at, pageSize }))]);
        const choices = page.items.map((entry) => ({ value: entry.id, label: titleOf(lang, form, entry) ?? entry.id }));
        return [type, { found: true, total: page.total, choices }];
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return [type, { found: false, total: 0, choices: [] }];
        throw error;
      }
    }),
  );
  return Object.fromEntries(loaded);
}

export function EntriesScreen({ handle }: { readonly handle: string }): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const [page, setPage] = useState(1);
  const form = useLoad<FormDescription>(() => api.content.form(store.id, handle), `${store.id}|${handle}`);
  const entries = useLoad(() => firstPages(page, (at, pageSize) => api.content.entries(store.id, handle, { page: at, pageSize })), `${store.id}|${handle}|${String(page)}`);
  return (
    <Loaded loader={form}>
      {(description) => (
        <>
          <PageHead title={pick(lang, description.name.ar, description.name.en)}>
            <a className="btn" href={hashOf({ screen: 'type-edit', storeId: store.id, handle })}>
              {tr('entries.edit.type')}
            </a>
            <a className="btn primary" href={hashOf({ screen: 'entry-new', storeId: store.id, handle })}>
              {tr('entries.new')}
            </a>
          </PageHead>
          <Loaded loader={entries}>
            {(result) =>
              result.items.length === 0 ? (
                <Empty title={tr('entries.empty')} hint={tr('entries.empty.hint')} />
              ) : (
                <>
                  <div className="table-wrap">
                    <table aria-label={tr('entries.table')}>
                      <thead>
                        <tr>
                          <th scope="col">{tr('entries.col.entry')}</th>
                          <th scope="col">{tr('entries.col.status')}</th>
                          <th scope="col">{tr('entries.col.updated')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.items.map((entry) => (
                          <tr key={entry.id}>
                            <td>
                              <a href={hashOf({ screen: 'entry', storeId: store.id, handle, entryId: entry.id })}>{titleOf(lang, description, entry) ?? tr('entries.untitled')}</a>
                            </td>
                            <td>
                              <StatusPill status={entry.status} />
                            </td>
                            <td dir="ltr">{entry.updatedAt.slice(0, 10)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {result.items.length < result.total ? (
                    <button type="button" className="bordered" onClick={() => setPage((n) => n + 1)}>
                      {tr('products.more')}
                    </button>
                  ) : null}
                </>
              )
            }
          </Loaded>
        </>
      )}
    </Loaded>
  );
}

interface Source {
  readonly form: FormDescription;
  readonly entry: Entry | undefined;
  readonly refs: FormRefs;
}

export function EntryScreen({ handle, entryId }: { readonly handle: string; readonly entryId: string | undefined }): ReactElement {
  const { api, lang } = usePanel();
  const store = useStore();
  const source = useLoad<Source>(async () => {
    const [form, entry, products, collections, media] = await Promise.all([
      api.content.form(store.id, handle),
      entryId === undefined ? Promise.resolve(undefined) : api.content.entry(store.id, handle, entryId),
      loadProducts(api, store.id),
      api.collections.list(store.id),
      api.media.list(store.id, { limit: 100 }),
    ]);
    const refs: FormRefs = {
      products: products.items.map((p) => ({ value: p.id, label: pick(lang, p.titleAr, p.titleEn) })),
      collections: collections.map((c) => ({ value: c.id, label: pick(lang, c.titleAr, c.titleEn) })),
      media: media.items.flatMap((item, index) => (item.width === null || item.height === null ? [] : [{ id: item.id, url: item.url, width: item.width, height: item.height, name: String(index + 1) }])),
      entries: await entryChoices(api, store.id, targetsOf(form), lang),
    };
    return { form, entry, refs };
  }, `${store.id}|${handle}|${entryId ?? ''}|${lang}`);
  return <Loaded loader={source}>{(loaded) => <EntryForm source={loaded} handle={handle} />}</Loaded>;
}

function EntryForm({ source, handle }: { readonly source: Source; readonly handle: string }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const { form, entry, refs } = source;
  const ctx = { digits: digitsOf(store.currency) };
  const [values, setValues] = useState<FormValues>(() => initialValues(form, entry?.values, ctx));
  const [errors, setErrors] = useState<FormErrors>({});
  const [status, setStatus] = useState<string>(entry?.status ?? 'active');
  const [position, setPosition] = useState(String(entry?.position ?? 0));
  const action = useAction();
  const confirm = useConfirm();
  const name = pick(lang, form.name.ar, form.name.en);
  const visible = form.fields.length > 0;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const found = validateForm(form, values, ctx);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const place = Number(position);
    const body = { values: toPayload(form, values, ctx), status, ...(Number.isInteger(place) && place >= 0 ? { position: place } : {}) };
    const saved = await action.run(() => (entry === undefined ? api.content.createEntry(store.id, handle, body) : api.content.updateEntry(store.id, handle, entry.id, body)));
    if (saved === undefined) return;
    notify(tr('entry.saved'));
    go({ screen: 'entries', storeId: store.id, handle });
  }

  async function remove(): Promise<void> {
    if (entry === undefined || !(await confirm.ask(tr('entries.delete.confirm')))) return;
    const done = await action.run(async () => { await api.content.deleteEntry(store.id, handle, entry.id); return true; });
    if (done === undefined) return;
    notify(tr('entries.deleted'));
    go({ screen: 'entries', storeId: store.id, handle });
  }

  return (
    <>
      {confirm.dialog}
      <PageHead title={name}>
        <a className="btn" href={hashOf({ screen: 'entries', storeId: store.id, handle })}>
          {tr('entries.table')}
        </a>
      </PageHead>
      <form className="card" aria-label={tr(entry === undefined ? 'entry.form.new' : 'entry.form.edit', { name })} onSubmit={(event) => void submit(event)} noValidate>
        {visible ? <FormFields form={form} lang={lang} values={values} errors={errors} refs={refs} onChange={(next) => { setValues(next); setErrors({}); }} idPrefix="entry" /> : <p className="hint">{tr('entry.nofields')}</p>}
        <div className="field-pair">
          <SelectField label={tr('entry.status')} value={status} onChange={setStatus}>
            {ENTRY_STATUSES.map((kind) => (
              <option key={kind} value={kind}>
                {named(lang, 'status.', kind)}
              </option>
            ))}
          </SelectField>
          <TextField label={tr('entry.position')} value={position} onChange={setPosition} dir="ltr" inputMode="numeric" />
        </div>
        {Object.keys(errors).length > 0 ? (
          <p className="notice error" role="alert">
            {tr('form.summary', { count: Object.keys(errors).length })}
          </p>
        ) : null}
        <ErrorNotice error={action.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={action.busy}>
            {tr('entry.save')}
          </button>
          {entry === undefined ? null : (
            <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove()}>
              {tr('entries.delete')}
            </button>
          )}
        </div>
      </form>
    </>
  );
}
