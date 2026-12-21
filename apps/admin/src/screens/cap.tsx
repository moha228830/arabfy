// The platform's daily AI cut-off (spec 12.6, 13.5): the figure in force and a form to set it, in dollars. Used by the
// builds screen and the metrics screen, so the two never disagree about how a cap is typed.
import { useState, type ReactElement } from 'react';
import { money, useConsole } from '../i18n.ts';
import { ErrorLine, Field, useAction } from '../ui.tsx';

/** Dollars typed as digits to micro-dollars as digits, so no float ever touches the amount. */
export function microOfDollars(text: string): string {
  const [whole = '0', fraction = ''] = text.trim().split('.');
  return `${whole}${fraction.padEnd(6, '0')}`.replace(/^0+(?=\d)/u, '');
}

export const validDollars = (text: string): boolean => /^\d{1,7}(\.\d{1,6})?$/u.test(text.trim());

export function CapForm({ capMicroUsd, onSaved }: { readonly capMicroUsd: string | null | undefined; readonly onSaved: () => void }): ReactElement {
  const { http, tr } = useConsole();
  const [cap, setCap] = useState('');
  const action = useAction(onSaved);
  return (
    <>
      <p>
        {tr('jobs.cap')}: <strong>{capMicroUsd === null || capMicroUsd === undefined ? tr('jobs.cap.default') : money(capMicroUsd)}</strong>
      </p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(() => http.do('PUT', '/v1/admin/cap', { limitMicroUsd: microOfDollars(cap) }));
        }}
      >
        <Field label={tr('jobs.cap')} value={cap} onChange={setCap} dir="ltr" />
        <button type="submit" className="primary" disabled={action.busy || !validDollars(cap)}>
          {tr('jobs.cap.save')}
        </button>
      </form>
      <ErrorLine text={action.error} />
    </>
  );
}
