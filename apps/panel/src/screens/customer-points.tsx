// A customer's points on their page (spec 18.14): the balance, every movement, and a manual adjustment with its reason.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { CustomerPoints } from '../api/marketing-api.ts';
import { named } from '../lib/i18n.ts';
import { normaliseNumber } from '../lib/money.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { dayText } from './customers.tsx';

export function CustomerPointsCard({ customerId }: { readonly customerId: string }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad<CustomerPoints>(() => api.loyalty.customer(store.id, customerId), `points|${store.id}|${customerId}`);
  return (
    <section className="card" aria-label={tr('lo.points.title')}>
      <h2>{tr('lo.points.title')}</h2>
      <Loaded loader={loader}>{(points) => <Body points={points} onChanged={loader.set} />}</Loaded>
    </section>
  );
}

function Body({ points, onChanged }: { readonly points: CustomerPoints; readonly onChanged: (points: CustomerPoints) => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const action = useAction();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const saved = await action.run(() => api.loyalty.adjust(store.id, points.customerId, { points: normaliseNumber(amount), reason: reason.trim() }));
    if (saved === undefined) return;
    setAmount('');
    setReason('');
    notify(tr('lo.adjusted'));
    onChanged(saved);
  }

  return (
    <>
      <p>
        <strong>{tr('lo.points.balance', { available: points.available, pending: points.pending })}</strong>
      </p>
      <ul className="plain" aria-label={tr('lo.points.history')}>
        {points.entries.map((entry, index) => (
          <li key={`${entry.at}|${String(index)}`}>
            {named(lang, 'lo.kind.', entry.kind)} · <span dir="ltr">{entry.points}</span>
            {entry.orderNumber === null ? '' : ` · ${tr('gc.order_n', { n: entry.orderNumber })}`}
            {entry.reason === '' ? '' : ` · ${entry.reason}`} · {dayText(lang, entry.at)}
          </li>
        ))}
      </ul>
      <form aria-label={tr('lo.adjust')} onSubmit={(event) => void submit(event)} noValidate>
        <h3>{tr('lo.adjust')}</h3>
        <div className="field-pair">
          <TextField label={tr('lo.adjust.points')} value={amount} onChange={setAmount} dir="ltr" inputMode="numeric" />
          <TextField label={tr('lo.adjust.reason')} value={reason} onChange={setReason} maxLength={300} />
        </div>
        <ErrorNotice error={action.error} />
        <button type="submit" className="primary" disabled={action.busy || amount.trim() === ''}>
          {tr('lo.adjust.save')}
        </button>
      </form>
    </>
  );
}
