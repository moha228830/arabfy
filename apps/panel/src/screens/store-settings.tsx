// The general settings of the store (spec 13.4): the name and the description in both languages, the languages the
// store offers, the logo, the address with its copy button and the way to open the store, and the way to the theme
// editor on the main page. The currency is shown and explained: it is fixed when the store is made. One save writes
// it all, and the storefront serves it from that moment (the page revision moves with the save).
import { useRef, useState, type ChangeEvent, type ReactElement } from 'react';
import type { StoreProfile } from '../api/home-schemas.ts';
import { hashOf } from '../lib/router.ts';
import { currencyName } from '../lib/money.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { PauseCard } from './pause-card.tsx';

const NAME_MAX = 80;
const DESCRIPTION_MAX = 500;

type Locale = 'ar' | 'en';

interface Draft {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly locales: readonly Locale[];
  readonly primaryLocale: Locale;
  readonly logo: StoreProfile['logo'];
}

const draftOf = (profile: StoreProfile): Draft => ({
  nameAr: profile.nameAr,
  nameEn: profile.nameEn,
  descriptionAr: profile.descriptionAr,
  descriptionEn: profile.descriptionEn,
  locales: profile.locales,
  primaryLocale: profile.primaryLocale,
  logo: profile.logo,
});

function AddressCard({ profile }: { readonly profile: StoreProfile }): ReactElement {
  const { tr, notify } = usePanel();
  const store = useStore();
  const field = useRef<HTMLInputElement>(null);
  const live = profile.status === 'active';
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(profile.address);
      notify(tr('general.address.copied'));
    } catch {
      // No clipboard for this page: leave the address selected, ready for the merchant's own copy.
      field.current?.select();
    }
  }
  return (
    <section className="card" aria-labelledby="general-address">
      <h2 id="general-address">{tr('general.address')}</h2>
      <div className="row address-row">
        <input ref={field} readOnly dir="ltr" value={profile.address} aria-label={tr('general.address')} onFocus={(event) => event.target.select()} />
        <button type="button" className="bordered" onClick={() => void copy()}>
          {tr('general.address.copy')}
        </button>
        <a className="btn bordered" href={profile.address} target="_blank" rel="noopener noreferrer">
          {tr('general.address.open')}
        </a>
      </div>
      {live ? null : <p className="hint">{tr('general.address.notlive')}</p>}
      <p className="hint">{tr('general.editor.hint')}</p>
      <p>
        <a className="btn primary" href={`/#/p/${encodeURIComponent(store.id)}`}>
          {tr('general.editor')}
        </a>{' '}
        <a className="btn bordered" href={hashOf({ screen: 'customize', storeId: store.id })}>
          {tr('customize.open')}
        </a>
      </p>
      <p className="hint">{tr('customize.openHint')}</p>
    </section>
  );
}

function Form({ profile, onSaved }: { readonly profile: StoreProfile; readonly onSaved: (next: StoreProfile) => void }): ReactElement {
  const { api, lang, tr, notify, refreshStores } = usePanel();
  const store = useStore();
  const [draft, setDraft] = useState<Draft>(() => draftOf(profile));
  const [problem, setProblem] = useState<'name' | 'languages' | undefined>(undefined);
  const save = useAction();
  const upload = useAction();
  const change = (patch: Partial<Draft>): void => setDraft((was) => ({ ...was, ...patch }));

  function toggle(locale: Locale, on: boolean): void {
    const next = (['ar', 'en'] as const).filter((l) => (l === locale ? on : draft.locales.includes(l)));
    // The main language is always one of the offered ones.
    change({ locales: next, primaryLocale: next.includes(draft.primaryLocale) ? draft.primaryLocale : (next[0] ?? draft.primaryLocale) });
  }

  async function chooseLogo(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.target;
    const file = input.files?.[0];
    if (file === undefined) return;
    const stored = await upload.run(async () => api.media.upload(store.id, { bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name, contentType: file.type }));
    input.value = '';
    if (stored !== undefined) change({ logo: { mediaId: stored.id, url: stored.url } });
  }

  async function submit(): Promise<void> {
    if (draft.nameAr.trim() === '' && draft.nameEn.trim() === '') {
      setProblem('name');
      return;
    }
    if (draft.locales.length === 0) {
      setProblem('languages');
      return;
    }
    setProblem(undefined);
    const saved = await save.run(() =>
      api.profile.save(store.id, {
        nameAr: draft.nameAr,
        nameEn: draft.nameEn,
        descriptionAr: draft.descriptionAr,
        descriptionEn: draft.descriptionEn,
        locales: draft.locales,
        primaryLocale: draft.primaryLocale,
        logoMediaId: draft.logo?.mediaId ?? null,
      }),
    );
    if (saved === undefined) return;
    onSaved(saved);
    // The save renames the store too: the name in the sidebar is read from the list of stores, so ask for it again.
    refreshStores?.();
    setDraft(draftOf(saved));
    notify(tr('general.saved'));
  }

  const nameError = problem === 'name' ? tr('general.name.missing') : undefined;
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        noValidate
      >
        <section className="card" aria-labelledby="general-names">
          <h2 id="general-names">{tr('general.title')}</h2>
          <p className="hint">{tr('general.hint')}</p>
          <div className="field-pair">
            <TextField label={tr('general.name.ar')} value={draft.nameAr} onChange={(nameAr) => change({ nameAr })} dir="rtl" lang="ar" maxLength={NAME_MAX} error={nameError} />
            <TextField label={tr('general.name.en')} value={draft.nameEn} onChange={(nameEn) => change({ nameEn })} dir="ltr" lang="en" maxLength={NAME_MAX} invalid={nameError !== undefined} />
          </div>
          <p className="hint">{tr('general.name.hint', { max: NAME_MAX })}</p>
          <div className="field-pair">
            <TextField multiline label={tr('general.desc.ar')} value={draft.descriptionAr} onChange={(descriptionAr) => change({ descriptionAr })} dir="rtl" lang="ar" maxLength={DESCRIPTION_MAX} />
            <TextField multiline label={tr('general.desc.en')} value={draft.descriptionEn} onChange={(descriptionEn) => change({ descriptionEn })} dir="ltr" lang="en" maxLength={DESCRIPTION_MAX} />
          </div>
          <p className="hint">{tr('general.desc.hint', { max: DESCRIPTION_MAX })}</p>
        </section>

        <section className="card" aria-labelledby="general-currency">
          <h2 id="general-currency">{tr('general.currency')}</h2>
          <p>
            <strong data-currency={profile.currency}>{currencyName(lang, profile.currency)}</strong>
          </p>
          <p className="hint">{tr('general.currency.locked')}</p>
        </section>

        <section className="card" aria-labelledby="general-languages">
          <h2 id="general-languages">{tr('general.languages')}</h2>
          <p className="hint">{tr('general.languages.hint')}</p>
          <div className="row">
            <CheckField label={tr('general.language.ar')} checked={draft.locales.includes('ar')} onChange={(on) => toggle('ar', on)} />
            <CheckField label={tr('general.language.en')} checked={draft.locales.includes('en')} onChange={(on) => toggle('en', on)} />
          </div>
          {problem === 'languages' ? (
            <p className="field-error" role="alert">
              {tr('general.languages.none')}
            </p>
          ) : null}
          <SelectField label={tr('general.primary')} value={draft.primaryLocale} onChange={(value) => change({ primaryLocale: value === 'en' ? 'en' : 'ar' })}>
            {draft.locales.map((locale) => (
              <option key={locale} value={locale}>
                {tr(locale === 'ar' ? 'general.language.ar' : 'general.language.en')}
              </option>
            ))}
          </SelectField>
        </section>

        <section className="card" aria-labelledby="general-logo">
          <h2 id="general-logo">{tr('general.logo')}</h2>
          {draft.logo === null ? <p className="hint">{tr('general.logo.none')}</p> : <img className="logo-preview" src={draft.logo.url} alt={tr('general.logo.alt')} />}
          <div className="field">
            <label htmlFor="general-logo-file">{tr('general.logo.upload')}</label>
            <input id="general-logo-file" type="file" accept="image/*" disabled={upload.busy} onChange={(event) => void chooseLogo(event)} />
            <p className="hint">{tr('general.logo.hint')}</p>
          </div>
          <ErrorNotice error={upload.error} />
          {draft.logo === null ? null : (
            <button type="button" className="bordered" onClick={() => change({ logo: null })}>
              {tr('general.logo.remove')}
            </button>
          )}
        </section>

        <ErrorNotice error={save.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={save.busy}>
            {save.busy ? tr('state.saving') : tr('general.save')}
          </button>
        </div>
      </form>
      <AddressCard profile={profile} />
      <PauseCard />
    </>
  );
}

export function StoreSettingsScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const profile = useLoad(() => api.profile.get(store.id), `profile:${store.id}`);
  return (
    <>
      <PageHead title={tr('general.title')} />
      <Loaded loader={profile}>{(data) => <Form key={`${data.nameAr}|${data.nameEn}|${data.logo?.mediaId ?? ''}`} profile={data} onSaved={profile.set} />}</Loaded>
    </>
  );
}
