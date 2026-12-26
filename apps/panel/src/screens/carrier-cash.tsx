// The cash carriers hold for the merchant (spec 18.7.1): per carrier, the delivered parcels whose cash it collected and has not paid,
// a form to record a payment received (amount, date, the carrier's own reference, the parcels it paid for), and the payments recorded.
// The sums are the server's; the panel only checks what it can before asking, and the server (and the database) refuse the rest.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { CarrierOwed, CarrierSettlements } from '../api/shipping-schemas.ts';
import { named } from '../lib/i18n.ts';
import { digitsOf, formatMinor, majorToMinor } from '../lib/money.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/u;

export function CarrierCashSection(): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const loader = useLoad<CarrierSettlements>(() => api.settlements.list(store.id), store.id);
  return (
    <section aria-labelledby="cash-title">
      <h2 id="cash-title" className="section-title">
        {tr('shp.cash.title')}
      </h2>
      <p className="hint">{tr('shp.cash.hint')}</p>
      <Loaded loader={loader}>
        {(data) => (
          <>
            {data.carriers.length === 0 ? <p className="hint">{tr('shp.cash.empty')}</p> : data.carriers.map((c) => <Owed key={c.carrierApp} owed={c} onRecorded={loader.reload} />)}
            <h3>{tr('shp.cash.history')}</h3>
            {data.settlements.length === 0 ? (
              <p className="hint">{tr('shp.cash.history.empty')}</p>
            ) : (
              <ul aria-label={tr('shp.cash.history')}>
                {data.settlements.map((s) => (
                  <li key={s.id} dir="auto">
                    {tr('shp.cash.history.row', { date: s.settledOn, carrier: named(lang, 'carrier.', s.carrierApp), amount: formatMinor(s.amountMinor, s.currency, lang), count: s.parcelCount })}
                    {s.reference === '' ? '' : ` · ${s.reference}`}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Loaded>
    </section>
  );
}

function Owed({ owed, onRecorded }: { readonly owed: CarrierOwed; readonly onRecorded: () => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(owed.parcels.map((p) => p.shipmentId)));
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [reference, setReference] = useState('');
  const [problem, setProblem] = useState<'shp.cash.err.parcels' | 'shp.cash.err.amount' | 'shp.cash.err.date' | 'shp.cash.err.exceeds' | undefined>(undefined);
  const carrier = named(lang, 'carrier.', owed.carrierApp);
  const picked = owed.parcels.filter((p) => chosen.has(p.shipmentId));
  const pickedSum = picked.reduce((sum, p) => sum + BigInt(p.collectedMinor), 0n);

  function toggle(id: string): void {
    setProblem(undefined);
    setChosen((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const minor = majorToMinor(amount, digitsOf(owed.currency));
    if (picked.length === 0) return setProblem('shp.cash.err.parcels');
    if (minor === undefined || BigInt(minor) <= 0n) return setProblem('shp.cash.err.amount');
    if (!DATE.test(date.trim())) return setProblem('shp.cash.err.date');
    if (BigInt(minor) > pickedSum) return setProblem('shp.cash.err.exceeds');
    setProblem(undefined);
    const made = await action.run(() => api.settlements.record(store.id, { carrierApp: owed.carrierApp, amountMinor: minor, settledOn: date.trim(), ...(reference.trim() === '' ? {} : { reference: reference.trim() }), shipmentIds: picked.map((p) => p.shipmentId) }));
    if (made === undefined) return;
    notify(tr('shp.cash.recorded'));
    setAmount('');
    setReference('');
    onRecorded();
  }

  return (
    <form className="card" aria-label={tr('shp.cash.form', { carrier })} onSubmit={(event) => void submit(event)} noValidate>
      <h3>{tr('shp.cash.owed', { carrier, amount: formatMinor(owed.owedMinor, owed.currency, lang) })}</h3>
      <ul className="plain">
        {owed.parcels.map((p) => (
          <li key={p.shipmentId}>
            <label>
              <input type="checkbox" checked={chosen.has(p.shipmentId)} onChange={() => toggle(p.shipmentId)} /> {tr('shp.cash.parcel', { number: p.orderNumber, waybill: p.waybill, amount: formatMinor(p.collectedMinor, owed.currency, lang) })}
            </label>
          </li>
        ))}
      </ul>
      <div className="field-pair">
        <TextField label={tr('shp.cash.amount')} value={amount} onChange={(v) => { setAmount(v); setProblem(undefined); }} dir="ltr" inputMode="decimal" hint={tr('shp.cash.amount.hint')} />
        <TextField label={tr('shp.cash.date')} value={date} onChange={(v) => { setDate(v); setProblem(undefined); }} dir="ltr" placeholder="2030-01-31" />
      </div>
      <TextField label={tr('shp.cash.reference')} value={reference} onChange={setReference} dir="ltr" maxLength={120} />
      {problem === undefined ? null : (
        <p className="notice error" role="alert">
          {tr(problem)}
        </p>
      )}
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('shp.cash.record')}
      </button>
    </form>
  );
}
