// Erasing a shopper (spec 17, SEC-10): a number, then a plain second step that says what is about to happen,
// and only then the call. The owner alone sees it; the server refuses anyone else all the same.
import { useState, type FormEvent, type ReactElement } from 'react';
import { usePanel, useStore } from '../ui/context.tsx';
import { TextField } from '../ui/fields.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

export function ErasureSection(): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [phone, setPhone] = useState('');
  const [asking, setAsking] = useState(false);
  const [missing, setMissing] = useState(false);
  const action = useAction();

  function start(event: FormEvent): void {
    event.preventDefault();
    if (phone.trim() === '') {
      setMissing(true);
      return;
    }
    setMissing(false);
    setAsking(true);
  }
  async function erase(): Promise<void> {
    const done = await action.run(() => api.shoppers.erase(store.id, phone.trim()));
    if (done === undefined) return;
    notify(tr('erase.done', { count: done.orders }));
    setPhone('');
    setAsking(false);
  }

  return (
    <form className="card" aria-label={tr('erase.title')} onSubmit={start} noValidate>
      <h2>{tr('erase.title')}</h2>
      <p className="hint">{tr('erase.hint')}</p>
      <TextField label={tr('erase.phone')} value={phone} onChange={(value) => { setPhone(value); setAsking(false); }} dir="ltr" inputMode="text" error={missing ? tr('erase.err.phone') : undefined} />
      <ErrorNotice error={action.error} />
      {asking ? (
        <div className="notice warn" role="alert">
          <span>{tr('erase.ask')}</span>
          <div className="spacer" />
          <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void erase()}>
            {tr('erase.confirm')}
          </button>
        </div>
      ) : (
        <button type="submit" className="bordered danger">
          {tr('erase.start')}
        </button>
      )}
    </form>
  );
}
