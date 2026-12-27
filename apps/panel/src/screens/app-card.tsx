// One app of the «التطبيقات» screen (spec 18.4): its state, and what the merchant may do with it now. A key is a password field that
// is sent once and never shown again; the card shows only that one is kept, and its last four characters when it has them.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { AppField, AppView } from '../api/apps-api.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { currencyName } from '../lib/money.ts';
import { hashOf } from '../lib/router.ts';
import { useConfirm } from '../ui/confirm.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { TextField } from '../ui/fields.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

const KINDS: Readonly<Record<string, MessageKey>> = {
  payment: 'apps.kind.payment',
  shipping: 'apps.kind.shipping',
  tax_invoice: 'apps.kind.tax_invoice',
  notifications: 'apps.kind.notifications',
  tracking: 'apps.kind.tracking',
};
const STATES: Readonly<Record<AppView['state'], MessageKey>> = {
  not_installed: 'apps.state.not_installed',
  installed: 'apps.state.installed',
  configured: 'apps.state.configured',
  enabled: 'apps.state.enabled',
  paused: 'apps.state.paused',
};

export function AppCard({ app, onChange }: { readonly app: AppView; readonly onChange: (next: AppView) => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const name = app.name[lang];
  const kind = KINDS[app.kind];
  const installed = app.state !== 'not_installed';
  // A tax invoice app is set up on the tax screen, step by step (its keys come from its own steps): this card only says where, and pauses or resumes it.
  const elsewhere = app.kind === 'tax_invoice';

  async function step(work: () => Promise<AppView>, done: MessageKey): Promise<void> {
    const next = await action.run(work);
    if (next === undefined) return;
    notify(tr(done));
    onChange(next);
  }
  async function remove(): Promise<void> {
    if (await confirm.ask(tr('apps.removeAsk'), tr('apps.remove'))) await step(() => api.apps.remove(store.id, app.id), 'apps.removed');
  }

  return (
    <section className="card app" data-app={app.id} data-state={app.state} aria-label={name}>
      <div className="page-head">
        <h2>{name}</h2>
        <span className={`pill${app.state === 'enabled' ? ' live' : app.state === 'paused' ? ' warn' : ''}`}>{tr(STATES[app.state])}</span>
      </div>
      <p>{app.description[lang]}</p>
      <p className="hint">
        {kind === undefined ? app.kind : tr(kind)} · {tr('apps.currencies', { currencies: app.currencies.map((c) => currencyName(lang, c)).join(lang === 'ar' ? '، ' : ', ') })}
      </p>
      {elsewhere ? (
        <p className="notice">
          {tr('zatca.appcard.hint')} <a href={hashOf({ screen: 'tax', storeId: store.id })}>{tr('nav.tax')}</a>
        </p>
      ) : null}
      {installed && !elsewhere ? <Settings app={app} onSaved={onChange} /> : null}
      {!installed && app.installable && !elsewhere ? (
        <button type="button" className="primary" disabled={action.busy} onClick={() => void step(() => api.apps.install(store.id, app.id), 'apps.installed')}>
          {tr('apps.install')}
        </button>
      ) : null}
      {!installed && !app.installable && !elsewhere ? <p className="notice">{tr('apps.locked')}</p> : null}
      {installed ? (
        <div className="actions">
          {app.state === 'configured' && !elsewhere ? (
            <button type="button" className="primary" disabled={action.busy} onClick={() => void step(() => api.apps.enable(store.id, app.id), 'apps.enabled')}>
              {tr('apps.enable')}
            </button>
          ) : null}
          {app.state === 'enabled' ? (
            <button type="button" className="bordered" disabled={action.busy} onClick={() => void step(() => api.apps.pause(store.id, app.id), 'apps.paused')}>
              {tr('apps.pause')}
            </button>
          ) : null}
          {app.state === 'paused' ? (
            <button type="button" className="primary" disabled={action.busy} onClick={() => void step(() => api.apps.resume(store.id, app.id), 'apps.resumed')}>
              {tr('apps.resume')}
            </button>
          ) : null}
          {app.state !== 'enabled' && !elsewhere ? (
            <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove()}>
              {tr('apps.remove')}
            </button>
          ) : null}
        </div>
      ) : null}
      {app.state === 'configured' ? <p className="hint">{tr('apps.enableNote')}</p> : null}
      {app.state === 'paused' ? <p className="hint">{tr(app.kind === 'shipping' ? 'apps.pausedNote.shipping' : 'apps.pausedNote')}</p> : null}
      {app.state === 'enabled' || app.state === 'installed' || app.state === 'configured' ? <p className="hint">{tr('apps.removeNote')}</p> : null}
      <ErrorNotice error={action.error} />
      {confirm.dialog}
    </section>
  );
}

function Settings({ app, onSaved }: { readonly app: AppView; readonly onSaved: (next: AppView) => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const valueOf = (f: AppField): string => typed[f.key] ?? (f.secret ? '' : (f.value ?? ''));

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    // What was typed: a plain setting that changed, and a key only when a new one was written. A key that was not touched is not sent.
    const sent: Record<string, string> = {};
    for (const f of app.fields) {
      const given = typed[f.key];
      if (given === undefined || given === '') continue;
      if (!f.secret && given === (f.value ?? '')) continue;
      sent[f.key] = given.trim();
    }
    if (Object.keys(sent).length === 0) {
      action.clear();
      notify(tr('apps.nothingTyped'));
      return;
    }
    const saved = await action.run(() => api.apps.save(store.id, app.id, sent));
    if (saved === undefined) return;
    setTyped({});
    notify(tr('apps.saved'));
    onSaved(saved);
  }

  return (
    <form aria-label={`${tr('apps.settings')}: ${app.name[lang]}`} onSubmit={(event) => void submit(event)} noValidate>
      <h3>{tr('apps.settings')}</h3>
      {app.fields.map((f) => (
        <TextField
          key={f.key}
          label={f.label[lang]}
          value={valueOf(f)}
          onChange={(value) => setTyped((was) => ({ ...was, [f.key]: value }))}
          type={f.secret ? 'password' : 'text'}
          dir="ltr"
          maxLength={f.maxLength}
          required={f.required}
          placeholder={f.secret ? (f.isSet ? (f.hint === null ? tr('apps.field.set') : tr('apps.field.setHint', { hint: f.hint })) : tr('apps.field.unset')) : undefined}
          hint={f.secret && f.isSet ? tr('apps.field.keep') : f.help?.[lang]}
        />
      ))}
      <TextField label={tr('apps.notify.title')} value={app.notifyUrl} onChange={() => undefined} dir="ltr" disabled hint={tr(app.kind === 'shipping' ? 'apps.notify.hint.shipping' : 'apps.notify.hint')} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('apps.save')}
      </button>
    </form>
  );
}
