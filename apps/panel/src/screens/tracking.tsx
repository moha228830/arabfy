// The pixels' cookie notice, who is asked to confirm a cash-on-delivery order, and what Meta needs for WhatsApp (spec 18.16).
// The IDs and tokens themselves are entered on the apps page.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { ConfirmationSettings, PixelSettings, WhatsappSetup } from '../api/marketing-api.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, SelectField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function TrackingScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const canWrite = store.role === 'owner' || store.scopes.includes('write_marketing');
  const pixels = useLoad(() => api.marketing.pixels(store.id), store.id);
  const confirmations = useLoad(() => api.marketing.confirmationSettings(store.id), store.id);
  const whatsapp = useLoad(() => api.marketing.whatsapp(store.id), store.id);
  return (
    <>
      <PageHead title={tr('tracking.title')} />
      <p className="hint">
        {tr('tracking.apps')} <a href={hashOf({ screen: 'apps', storeId: store.id })}>{tr('tracking.apps.link')}</a>
      </p>
      <Loaded loader={pixels}>{(settings) => <Consent settings={settings} canWrite={canWrite} onSaved={pixels.set} />}</Loaded>
      <Loaded loader={confirmations}>{(settings) => <Confirmation start={settings} canWrite={canWrite} onSaved={confirmations.set} />}</Loaded>
      <Loaded loader={whatsapp}>{(setup) => <Whatsapp setup={setup} />}</Loaded>
    </>
  );
}

function Consent({ settings, canWrite, onSaved }: { readonly settings: PixelSettings; readonly canWrite: boolean; readonly onSaved: (settings: PixelSettings) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  return (
    <section className="card" aria-label={tr('tracking.consent.title')}>
      <h2>{tr('tracking.consent.title')}</h2>
      <CheckField
        label={tr('tracking.consent.label')}
        checked={settings.cookieBanner}
        disabled={!canWrite || action.busy}
        onChange={(cookieBanner) => {
          void action.run(async () => {
            onSaved(await api.marketing.savePixels(store.id, { cookieBanner }));
            notify(tr('tracking.saved'));
          });
        }}
      />
      <p className="hint">{tr('tracking.consent.hint')}</p>
      <ErrorNotice error={action.error} />
    </section>
  );
}

function Confirmation({ start, canWrite, onSaved }: { readonly start: ConfirmationSettings; readonly canWrite: boolean; readonly onSaved: (settings: ConfirmationSettings) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [mode, setMode] = useState<ConfirmationSettings['mode']>(start.mode);
  const [threshold, setThreshold] = useState(String(start.riskThreshold));
  const [hours, setHours] = useState(String(start.noReplyHours));
  const [autoConfirm, setAutoConfirm] = useState(start.autoConfirm);
  const [autoCancel, setAutoCancel] = useState(start.autoCancel);
  const save = (event: FormEvent): void => {
    event.preventDefault();
    void action.run(async () => {
      onSaved(await api.marketing.saveConfirmationSettings(store.id, { mode, riskThreshold: Number(threshold), noReplyHours: Number(hours), autoConfirm, autoCancel }));
      notify(tr('tracking.saved'));
    });
  };
  return (
    <form className="card" aria-label={tr('codc.title')} onSubmit={save}>
      <h2>{tr('codc.title')}</h2>
      <p className="hint">{tr('codc.hint')}</p>
      <SelectField label={tr('codc.mode')} value={mode} onChange={(value) => setMode(value === 'all' || value === 'risk' ? value : 'off')}>
        <option value="off">{tr('codc.mode.off')}</option>
        <option value="all">{tr('codc.mode.all')}</option>
        <option value="risk">{tr('codc.mode.risk')}</option>
      </SelectField>
      {mode === 'risk' ? (
        <div className="field">
          <label htmlFor="cod-threshold">{tr('codc.threshold')}</label>
          <input id="cod-threshold" type="number" min={1} max={100} dir="ltr" required value={threshold} onChange={(event) => setThreshold(event.target.value)} />
        </div>
      ) : null}
      <CheckField label={tr('codc.autoConfirm')} checked={autoConfirm} onChange={setAutoConfirm} />
      <CheckField label={tr('codc.autoCancel')} checked={autoCancel} onChange={setAutoCancel} />
      <div className="field">
        <label htmlFor="cod-hours">{tr('codc.hours')}</label>
        <input id="cod-hours" type="number" min={1} max={168} dir="ltr" required value={hours} onChange={(event) => setHours(event.target.value)} />
      </div>
      <ErrorNotice error={action.error} />
      <button type="submit" disabled={!canWrite || action.busy}>
        {tr('tracking.save')}
      </button>
    </form>
  );
}

function Whatsapp({ setup }: { readonly setup: WhatsappSetup }): ReactElement {
  const { tr, lang } = usePanel();
  return (
    <section className="card" aria-label={tr('wa.title')}>
      <h2>{tr('wa.title')}</h2>
      {setup.installed ? (
        <dl className="facts">
          <dt>{tr('wa.url')}</dt>
          <dd dir="ltr">
            <code>{setup.webhookUrl}</code>
          </dd>
          <dt>{tr('wa.token')}</dt>
          <dd dir={setup.verifyToken === null ? undefined : 'ltr'}>{setup.verifyToken === null ? tr('wa.token.missing') : <code>{setup.verifyToken}</code>}</dd>
        </dl>
      ) : (
        <p>{tr('wa.missing')}</p>
      )}
      <h3>{tr('wa.templates')}</h3>
      <p className="hint">{tr('wa.templates.hint')}</p>
      <ul>
        {setup.templates.map((template) => (
          <li key={template.name}>
            <code dir="ltr">{template.name}</code>
            <p>{template.text[lang]}</p>
            {template.buttons.length === 0 ? null : (
              <p className="hint">
                {tr('wa.buttons')}: {template.buttons.map((button) => button[lang]).join(' · ')}
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
