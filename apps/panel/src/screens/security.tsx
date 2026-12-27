// The account's two-step sign-in (spec 18.13): set it up with an authenticator app (picture or typed secret, then one
// code), keep the recovery codes shown once, or turn it off with the password and a code. Nothing secret is kept on the
// screen after the codes are acknowledged.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { MfaEnrolment, MfaStatus } from '../api/security-api.ts';
import { usePanel } from '../ui/context.tsx';
import { TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

function Setup({ onDone }: { readonly onDone: (codes: readonly string[]) => void }): ReactElement {
  const { api, tr } = usePanel();
  const action = useAction();
  const [password, setPassword] = useState('');
  const [enrolment, setEnrolment] = useState<MfaEnrolment | undefined>(undefined);
  const [code, setCode] = useState('');

  async function start(event: FormEvent): Promise<void> {
    event.preventDefault();
    const answer = await action.run(() => api.security.start(password));
    if (answer === undefined) return;
    setPassword('');
    setEnrolment(answer);
  }
  async function confirm(event: FormEvent): Promise<void> {
    event.preventDefault();
    const answer = await action.run(() => api.security.confirm(code.trim()));
    if (answer !== undefined) onDone(answer.recoveryCodes);
  }

  if (enrolment === undefined) {
    return (
      <form className="card" onSubmit={(event) => void start(event)}>
        <TextField label={tr('mfa.password')} type="password" value={password} onChange={setPassword} required />
        <ErrorNotice error={action.error} />
        <button type="submit" className="primary" disabled={action.busy || password === ''}>
          {tr('mfa.start')}
        </button>
      </form>
    );
  }
  return (
    <form className="card" onSubmit={(event) => void confirm(event)}>
      <p>{tr('mfa.scan')}</p>
      {enrolment.qrSvg === null ? null : <img alt={tr('mfa.qr')} width={200} height={200} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(enrolment.qrSvg)}`} />}
      <p>
        {tr('mfa.secret')}: <code dir="ltr">{enrolment.secret}</code>
      </p>
      <TextField label={tr('mfa.code')} value={code} onChange={setCode} dir="ltr" inputMode="numeric" required />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy || code.trim() === ''}>
        {tr('mfa.confirm')}
      </button>
    </form>
  );
}

function TurnOff({ reload }: { readonly reload: () => void }): ReactElement {
  const { api, tr, notify, refreshStores } = usePanel();
  const action = useAction();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const done = await action.run(async () => { await api.security.disable(password, code.trim()); return true; });
    if (done === undefined) return;
    notify(tr('mfa.turned_off'));
    refreshStores?.();
    reload();
  }
  return (
    <form className="card" onSubmit={(event) => void submit(event)}>
      <h2>{tr('mfa.off.title')}</h2>
      <TextField label={tr('mfa.password')} type="password" value={password} onChange={setPassword} required />
      <TextField label={tr('mfa.off.code')} value={code} onChange={setCode} dir="ltr" required />
      <ErrorNotice error={action.error} />
      <button type="submit" className="bordered danger" disabled={action.busy || password === '' || code.trim() === ''}>
        {tr('mfa.off')}
      </button>
    </form>
  );
}

function RecoveryCodes({ codes, onDone }: { readonly codes: readonly string[]; readonly onDone: () => void }): ReactElement {
  const { tr } = usePanel();
  return (
    <div className="card" role="status">
      <h2>{tr('mfa.codes.title')}</h2>
      <p className="notice warn">{tr('mfa.codes.body')}</p>
      <ul dir="ltr" data-recovery-codes>
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <button type="button" className="primary" onClick={onDone}>
        {tr('mfa.codes.done')}
      </button>
    </div>
  );
}

function View({ status, reload }: { readonly status: MfaStatus; readonly reload: () => void }): ReactElement {
  const { tr, notify, refreshStores } = usePanel();
  const [codes, setCodes] = useState<readonly string[] | undefined>(undefined);
  if (codes !== undefined) {
    return (
      <RecoveryCodes
        codes={codes}
        onDone={() => {
          setCodes(undefined);
          // A store that asked for it opens now.
          refreshStores?.();
          reload();
        }}
      />
    );
  }
  return (
    <>
      <p>{status.enabled ? tr('mfa.status.on', { count: status.recoveryCodesLeft }) : tr('mfa.status.off')}</p>
      {status.enabled ? (
        <TurnOff reload={reload} />
      ) : (
        <Setup
          onDone={(fresh) => {
            notify(tr('mfa.turned_on'));
            setCodes(fresh);
          }}
        />
      )}
    </>
  );
}

export function SecurityScreen(): ReactElement {
  const { api, tr } = usePanel();
  const loader = useLoad(() => api.security.status(), 'account:security');
  return (
    <>
      <PageHead title={tr('mfa.title')} />
      <Loaded loader={loader}>{(status) => <View status={status} reload={loader.reload} />}</Loaded>
    </>
  );
}
