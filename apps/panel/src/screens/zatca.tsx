// Connecting the store to ZATCA's Fatoora platform (spec 18.9): four steps, each with its own state, button and failure, and the renewal.
// The server does the work and holds every key; this screen only asks for the one-time code and shows what came back, in ZATCA's own words.
import { useState, type ReactElement } from 'react';
import type { UnitBody, UnitView } from '../api/einvoice-api.ts';
import { named, type MessageKey } from '../lib/i18n.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { TextField } from '../ui/fields.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { ZatcaAttention } from './zatca-attention.tsx';
import { ZatcaDetailsForm } from './zatca-details.tsx';

const ORDER = ['draft', 'csid_issued', 'checked', 'active'] as const;

function Failure({ unit, step }: { readonly unit: UnitBody; readonly step: 'csid' | 'checks' | 'activate' | 'renew' }): ReactElement | null {
  const { tr, lang } = usePanel();
  if (unit.failedStep !== step || unit.failure === null) return null;
  // A check that failed names the document kind after a colon (`check_failed:credit_note`); the advice is the same for each.
  const code = unit.failure.code.split(':')[0] ?? unit.failure.code;
  const advice = named(lang, 'zatca.failed.', code) === code ? tr('zatca.failed.other') : named(lang, 'zatca.failed.', code);
  return (
    <div className="notice error" role="alert" data-failure={code}>
      <strong>{`${tr('zatca.failed.title')}: ${named(lang, 'zatca.failed.step.', step)}`}</strong>
      <p>{advice}</p>
      {unit.failure.messages.length === 0 ? null : (
        <>
          <p>{tr('zatca.failed.messages')}</p>
          <ul dir="ltr">
            {unit.failure.messages.map((m) => (
              <li key={`${m.code}-${m.message}`}>{`${m.code}: ${m.message}`}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function StepHead({ title, state }: { readonly title: MessageKey; readonly state: 'done' | 'current' | 'waiting' }): ReactElement {
  const { tr } = usePanel();
  return (
    <h3 data-step-state={state}>
      {tr(title)} <span className="pill">{tr(state === 'done' ? 'zatca.step.done' : state === 'current' ? 'zatca.step.current' : 'zatca.step.waiting')}</span>
    </h3>
  );
}

function OtpStep({ title, run, label, onDone, onFailed, disabled }: { readonly title: MessageKey; readonly run: (otp: string) => Promise<UnitView>; readonly label: MessageKey; readonly onDone: (view: UnitView) => void; readonly onFailed: () => void; readonly disabled?: boolean }): ReactElement {
  const { tr } = usePanel();
  const [otp, setOtp] = useState('');
  const action = useAction();
  async function submit(): Promise<void> {
    const view = await action.run(() => run(otp));
    setOtp('');
    // A step ZATCA refused is written on the unit by the server: the screen asks again to show it in ZATCA's words.
    if (view === undefined) onFailed();
    else onDone(view);
  }
  return (
    <div className="card" role="group" aria-label={tr(title)}>
      <TextField label={tr('zatca.otp.label')} value={otp} onChange={(value) => setOtp(value.replaceAll(/\D/gu, '').slice(0, 6))} dir="ltr" inputMode="numeric" maxLength={6} hint={tr('zatca.otp.hint')} disabled={disabled === true} />
      <ErrorNotice error={action.error} />
      <button type="button" className="primary" disabled={action.busy || otp.length !== 6 || disabled === true} onClick={() => void submit()}>
        {action.busy ? tr('zatca.working') : tr(label)}
      </button>
    </div>
  );
}

function Steps({ view, onChange, onFailed }: { readonly view: UnitView; readonly onChange: (view: UnitView) => void; readonly onFailed: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const unit = view.unit;
  const at = unit === null ? -1 : ORDER.indexOf(unit.state);
  const state = (done: number): 'done' | 'current' | 'waiting' => (at >= done ? 'done' : at === done - 1 ? 'current' : 'waiting');
  const checks = useAction();
  const activate = useAction();
  async function step(action: typeof checks, run: () => Promise<UnitView>, message: MessageKey): Promise<void> {
    const next = await action.run(run);
    if (next === undefined) {
      onFailed();
      return;
    }
    notify(tr(message));
    onChange(next);
  }
  return (
    <>
      <StepHead title="zatca.step.details" state={unit === null ? 'current' : 'done'} />
      <ZatcaDetailsForm view={view} onSaved={onChange} />
      <StepHead title="zatca.step.csid" state={state(1)} />
      {unit !== null && unit.state === 'draft' ? (
        <OtpStep
          title="zatca.step.csid"
          label="zatca.csid.run"
          run={(otp) => api.einvoice.requestCsid(store.id, otp)}
          onFailed={onFailed}
          onDone={(next) => {
            notify(tr('zatca.csid.done'));
            onChange(next);
          }}
        />
      ) : null}
      {unit === null ? null : <Failure unit={unit} step="csid" />}
      <StepHead title="zatca.step.checks" state={state(2)} />
      {unit !== null && unit.state === 'csid_issued' ? (
        <div className="card">
          <p className="hint">{tr('zatca.checks.hint')}</p>
          <ErrorNotice error={checks.error} />
          <button type="button" className="primary" disabled={checks.busy} onClick={() => void step(checks, () => api.einvoice.runChecks(store.id), 'zatca.checks.done')}>
            {checks.busy ? tr('zatca.working') : tr('zatca.checks.run')}
          </button>
        </div>
      ) : null}
      {unit === null ? null : <Failure unit={unit} step="checks" />}
      <StepHead title="zatca.step.activate" state={state(3)} />
      {unit !== null && unit.state === 'checked' ? (
        <div className="card">
          <p className="hint">{tr('zatca.activate.hint')}</p>
          <ErrorNotice error={activate.error} />
          <button type="button" className="primary" disabled={activate.busy} onClick={() => void step(activate, () => api.einvoice.activate(store.id), 'zatca.activate.done')}>
            {activate.busy ? tr('zatca.working') : tr('zatca.activate.run')}
          </button>
        </div>
      ) : null}
      {unit === null ? null : <Failure unit={unit} step="activate" />}
      {unit !== null && unit.state === 'active' ? (
        <>
          <p>{tr('zatca.signed', { count: unit.signed })}</p>
          <h3>{tr('zatca.renew.title')}</h3>
          <p className="hint">{tr('zatca.renew.hint')}</p>
          <OtpStep
            title="zatca.renew.title"
            label="zatca.renew.run"
            run={(otp) => api.einvoice.renew(store.id, otp)}
            onFailed={onFailed}
            onDone={(next) => {
              notify(tr('zatca.renew.done'));
              onChange(next);
            }}
          />
          <Failure unit={unit} step="renew" />
        </>
      ) : null}
    </>
  );
}

export function ZatcaSection(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad<UnitView>(() => api.einvoice.unit(store.id), store.id);
  return (
    <Loaded loader={loader}>
      {(view) => (
        <section aria-labelledby="zatca-title">
          <h2 id="zatca-title" className="section-title">
            {tr('zatca.title')}
          </h2>
          <p className="hint">{tr('zatca.intro')}</p>
          {view.eligible ? (
            <>
              <p>
                <strong>{tr('zatca.state.label')}:</strong> <span data-unit-state={view.unit?.state ?? 'draft'}>{tr(`zatca.unit.${view.unit?.state ?? 'draft'}`)}</span>
              </p>
              <p className="hint">{tr('zatca.standardNote')}</p>
              <Steps view={view} onChange={loader.set} onFailed={loader.reload} />
              {view.unit === null ? null : <ZatcaAttention active={view.unit.state === 'active'} />}
            </>
          ) : (
            <p className="notice warn">{tr('zatca.notEligible')}</p>
          )}
        </section>
      )}
    </Loaded>
  );
}
