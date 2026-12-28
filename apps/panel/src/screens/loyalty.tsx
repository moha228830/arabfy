// The loyalty programme (spec 18.14): its settings and the customers holding the most points.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { LoyaltySettings } from '../api/marketing-api.ts';
import { digitsOf, majorToMinor, minorToMajor, normaliseNumber } from '../lib/money.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function LoyaltyScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const settings = useLoad(() => api.loyalty.settings(store.id), store.id);
  return (
    <>
      <PageHead title={tr('lo.title')} />
      <Loaded loader={settings}>{(data) => <SettingsForm initial={data} />}</Loaded>
      <TopList />
    </>
  );
}

const WHOLE = /^\d{1,9}$/u;

function SettingsForm({ initial }: { readonly initial: LoyaltySettings }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const digits = digitsOf(store.currency);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [typed, setTyped] = useState({
    earnRate: initial.earnRate,
    value: minorToMajor(initial.pointValueMinor, digits),
    min: initial.minRedeemPoints,
    share: String(initial.maxSharePercent),
    expiry: initial.expiryMonths === null ? '' : String(initial.expiryMonths),
    welcome: initial.welcomePoints,
    window: String(initial.returnWindowDays),
  });
  const [bad, setBad] = useState(false);
  const action = useAction();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const n = normaliseNumber;
    const value = majorToMinor(typed.value, digits);
    const whole = [typed.min, typed.share, typed.welcome, typed.window].map(n);
    if (value === undefined || whole.some((w) => !WHOLE.test(w)) || (n(typed.expiry) !== '' && !WHOLE.test(n(typed.expiry)))) {
      setBad(true);
      return;
    }
    const [min = '0', share = '0', welcome = '0', window = '0'] = whole;
    const saved = await action.run(() =>
      api.loyalty.save(store.id, { enabled, earnRate: n(typed.earnRate), pointValueMinor: value, minRedeemPoints: min, maxSharePercent: Number(share), expiryMonths: n(typed.expiry) === '' ? null : Number(n(typed.expiry)), welcomePoints: welcome, returnWindowDays: Number(window) }),
    );
    if (saved !== undefined) notify(tr('lo.saved'));
  }

  const field = (key: keyof typeof typed, label: string, id: string): ReactElement => (
    <TextField key={id} label={label} value={typed[key]} onChange={(v) => { setTyped((was) => ({ ...was, [key]: v })); setBad(false); }} dir="ltr" inputMode="decimal" />
  );
  return (
    <form className="card" aria-label={tr('lo.title')} onSubmit={(event) => void submit(event)} noValidate>
      <CheckField label={tr('lo.enabled')} checked={enabled} onChange={setEnabled} />
      <div className="field-pair">
        {field('earnRate', tr('lo.rate'), 'rate')}
        {field('value', tr('lo.value', { currency: store.currency }), 'value')}
      </div>
      <div className="field-pair">
        {field('min', tr('lo.min'), 'min')}
        {field('share', tr('lo.share'), 'share')}
      </div>
      <div className="field-pair">
        {field('expiry', tr('lo.expiry'), 'expiry')}
        {field('welcome', tr('lo.welcome'), 'welcome')}
      </div>
      {field('window', tr('lo.window'), 'window')}
      {bad ? (
        <p className="notice error" role="alert">
          {tr('lo.bad')}
        </p>
      ) : null}
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('lo.save')}
      </button>
    </form>
  );
}

function TopList(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const top = useLoad(() => api.loyalty.top(store.id), `top|${store.id}`);
  return (
    <section className="card" aria-label={tr('lo.top')}>
      <h2>{tr('lo.top')}</h2>
      <Loaded loader={top}>
        {({ balances }) =>
          balances.length === 0 ? (
            <Empty title={tr('lo.top.empty')} />
          ) : (
            <div className="table-wrap">
              <table aria-label={tr('lo.top')}>
                <thead>
                  <tr>
                    <th scope="col">{tr('lo.col.customer')}</th>
                    <th scope="col">{tr('lo.col.available')}</th>
                    <th scope="col">{tr('lo.col.pending')}</th>
                  </tr>
                </thead>
                <tbody>
                  {balances.map((row) => (
                    <tr key={row.customerId}>
                      <td>
                        <a href={hashOf({ screen: 'customer', storeId: store.id, customerId: row.customerId })}>{row.name === '' ? row.phone : row.name}</a>
                      </td>
                      <td dir="ltr">{row.available}</td>
                      <td dir="ltr">{row.pending}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
    </section>
  );
}
