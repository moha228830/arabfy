// The cash-on-delivery fee (spec 10.1): whether the store charges one and how much, typed in the store's currency.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { CheckoutSettings } from '../api/sales-schemas.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { minorToMajor, digitsOf } from '../lib/money.ts';
import { codBody } from '../lib/sales-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function CodFeeSection(): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const settings = useLoad<CheckoutSettings>(() => api.checkout.get(store.id), store.id);
  return <Loaded loader={settings}>{(current) => <CodFee key={`${current.codFeeEnabled ? 'on' : 'off'}|${current.codFeeMinor}`} settings={current} onSaved={settings.set} />}</Loaded>;
}

function CodFee({ settings, onSaved }: { readonly settings: CheckoutSettings; readonly onSaved: (settings: CheckoutSettings) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [enabled, setEnabled] = useState(settings.codFeeEnabled);
  const [fee, setFee] = useState(minorToMajor(settings.codFeeMinor, digitsOf(store.currency)));
  const [error, setError] = useState<MessageKey | undefined>(undefined);
  const action = useAction();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = codBody({ enabled, fee }, store.currency);
    if (!made.ok) {
      setError(made.errors.fee);
      return;
    }
    const saved = await action.run(() => api.checkout.save(store.id, made.body));
    if (saved === undefined) return;
    notify(tr('cod.saved'));
    onSaved(saved);
  }

  return (
    <form className="card" aria-label={tr('cod.title')} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{tr('cod.title')}</h2>
      <CheckField label={tr('cod.enabled')} checked={enabled} onChange={(checked) => { setEnabled(checked); setError(undefined); }} />
      <TextField label={tr('cod.fee')} value={fee} onChange={(value) => { setFee(value); setError(undefined); }} dir="ltr" inputMode="decimal" hint={tr('money.hint', { currency: store.currency })} error={error === undefined ? undefined : tr(error)} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('cod.save')}
      </button>
    </form>
  );
}

