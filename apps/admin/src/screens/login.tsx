// The sign-in: the password, then the code (or the secret to enrol with, and the recovery codes once).
import { useState, type FormEvent, type ReactElement } from 'react';
import { Login } from '../schemas.ts';
import { useConsole } from '../i18n.ts';
import { ErrorLine, Field, useAction } from '../ui.tsx';

type Step = { readonly name: 'password' } | { readonly name: 'code'; readonly enrol: { readonly secret: string; readonly otpauthUri: string } | undefined } | { readonly name: 'codes'; readonly codes: readonly string[] };

export function LoginScreen({ expired, onDone }: { readonly expired: boolean; readonly onDone: () => void }): ReactElement {
  const { http, tr } = useConsole();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState('');
  const [step, setStep] = useState<Step>({ name: 'password' });
  const action = useAction();

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void action.run(async () => {
      const body = { email, password, ...(code.trim() === '' ? {} : { code: code.trim() }), ...(recovery.trim() === '' ? {} : { recoveryCode: recovery.trim() }) };
      const answer = await http.send('POST', '/v1/admin/login', body, Login);
      if (answer.status === 'mfa_required') setStep({ name: 'code', enrol: undefined });
      else if (answer.status === 'mfa_enrol') setStep({ name: 'code', enrol: { secret: answer.secret, otpauthUri: answer.otpauthUri } });
      else if (answer.recoveryCodes !== undefined) setStep({ name: 'codes', codes: answer.recoveryCodes });
      else onDone();
    });
  };

  if (step.name === 'codes') {
    return (
      <main className="login card" id="main">
        <h1>{tr('login.codes.title')}</h1>
        <p className="hint">{tr('login.codes.hint')}</p>
        <ul className="codes" dir="ltr">
          {step.codes.map((c) => (
            <li key={c}>
              <code>{c}</code>
            </li>
          ))}
        </ul>
        <button type="button" className="primary" onClick={onDone}>
          {tr('login.codes.done')}
        </button>
      </main>
    );
  }
  return (
    <main className="login card" id="main">
      <h1>{tr('login.title')}</h1>
      {expired ? <div className="notice warn" role="status">{tr('login.expired')}</div> : null}
      <form onSubmit={submit}>
        <Field label={tr('login.email')} type="email" value={email} onChange={setEmail} dir="ltr" required />
        <Field label={tr('login.password')} type="password" value={password} onChange={setPassword} dir="ltr" required />
        {step.name === 'code' ? (
          <>
            {step.enrol === undefined ? null : (
              <div className="notice" role="note">
                <div>
                  <p>{tr('login.enrol')}</p>
                  <p>
                    {tr('login.secret')}: <code dir="ltr">{step.enrol.secret}</code>
                  </p>
                  <p>
                    {tr('login.link')}: <code dir="ltr">{step.enrol.otpauthUri}</code>
                  </p>
                </div>
              </div>
            )}
            <Field label={tr('login.code')} value={code} onChange={setCode} dir="ltr" />
            {step.enrol === undefined ? <Field label={tr('login.recovery')} value={recovery} onChange={setRecovery} dir="ltr" /> : null}
          </>
        ) : null}
        <ErrorLine text={action.error} />
        <button type="submit" className="primary" disabled={action.busy}>
          {tr('login.continue')}
        </button>
      </form>
    </main>
  );
}
