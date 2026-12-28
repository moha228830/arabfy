// One affiliate's account (spec 18.14): each order's commission, marking what is payable as paid, the payments made,
// and the private page's link (shown once, when made).
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Statement } from '../api/marketing-api.ts';
import { named } from '../lib/i18n.ts';
import { formatMinor } from '../lib/money.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { dayText } from './customers.tsx';

export function AffiliateStatement({ affiliateId, onChanged }: { readonly affiliateId: string; readonly onChanged: () => void }): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const loader = useLoad<Statement>(() => api.affiliates.statement(store.id, affiliateId), `${store.id}|${affiliateId}`);
  return (
    <Loaded loader={loader}>
      {(statement) => (
        <Body
          statement={statement}
          onPaid={(next) => {
            loader.set(next);
            onChanged();
          }}
        />
      )}
    </Loaded>
  );
}

function Body({ statement, onPaid }: { readonly statement: Statement; readonly onPaid: (next: Statement) => void }): ReactElement {
  const { tr, lang } = usePanel();
  const money = (minor: string): string => formatMinor(minor, statement.currency, lang);
  const title = tr('af.of', { name: statement.affiliate.name });
  return (
    <section className="card" aria-label={title}>
      <h2>{title}</h2>
      {statement.lines.length === 0 ? (
        <p className="hint">{tr('af.lines.empty')}</p>
      ) : (
        <div className="table-wrap">
          <table aria-label={title}>
            <thead>
              <tr>
                {(['af.col.order', 'af.col.amount', 'af.col.commission', 'af.col.status'] as const).map((key) => (
                  <th key={key} scope="col">
                    {tr(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {statement.lines.map((line) => (
                <tr key={line.orderId}>
                  <td>
                    {tr('gc.order_n', { n: line.orderNumber })} · {dayText(lang, line.placedAt)}
                  </td>
                  <td dir="ltr">{money(line.amountMinor)}</td>
                  <td dir="ltr">{money(line.commissionMinor)}</td>
                  <td>{line.selfReferral ? tr('af.self') : named(lang, 'af.status.', line.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {BigInt(statement.payableMinor) > 0n ? <PayForm statement={statement} onPaid={onPaid} /> : null}
      {statement.payouts.length === 0 ? null : (
        <>
          <h3>{tr('af.payouts')}</h3>
          <ul className="plain" aria-label={tr('af.payouts')}>
            {statement.payouts.map((payout) => (
              <li key={payout.id}>
                <span dir="ltr">{money(payout.amountMinor)}</span> · {dayText(lang, payout.paidOn)}
                {payout.reference === '' ? '' : ` · ${payout.reference}`}
              </li>
            ))}
          </ul>
        </>
      )}
      <PageLink affiliateId={statement.affiliate.id} />
    </section>
  );
}

function PayForm({ statement, onPaid }: { readonly statement: Statement; readonly onPaid: (next: Statement) => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(() => new Date().toISOString().slice(0, 10));
  const action = useAction();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const next = await action.run(() => api.affiliates.pay(store.id, statement.affiliate.id, { reference: reference.trim(), paidOn }));
    if (next === undefined) return;
    notify(tr('af.paid_done'));
    onPaid(next);
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      <div className="field-pair">
        <TextField label={tr('af.reference')} value={reference} onChange={setReference} maxLength={120} />
        <TextField label={tr('af.paid_on')} value={paidOn} onChange={setPaidOn} dir="ltr" type="date" />
      </div>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('af.pay', { amount: formatMinor(statement.payableMinor, statement.currency, lang) })}
      </button>
    </form>
  );
}

function PageLink({ affiliateId }: { readonly affiliateId: string }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [url, setUrl] = useState<string | undefined>(undefined);
  const action = useAction();

  async function make(): Promise<void> {
    const made = await action.run(() => api.affiliates.link(store.id, affiliateId));
    if (made !== undefined) setUrl(made.url);
  }
  async function revoke(): Promise<void> {
    const done = await action.run(async () => {
      await api.affiliates.revokeLink(store.id, affiliateId);
      return true;
    });
    if (done === undefined) return;
    setUrl(undefined);
    notify(tr('af.page.revoked'));
  }

  return (
    <>
      <h3>{tr('af.page')}</h3>
      <div className="row">
        <button type="button" className="bordered" disabled={action.busy} onClick={() => void make()}>
          {tr('af.page.make')}
        </button>
        <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void revoke()}>
          {tr('af.page.revoke')}
        </button>
      </div>
      {url === undefined ? null : (
        <div className="notice" role="status">
          <label htmlFor="affiliate-page">{tr('af.page.url')}</label>
          <input id="affiliate-page" readOnly dir="ltr" value={url} onFocus={(event) => event.currentTarget.select()} />
        </div>
      )}
      <ErrorNotice error={action.error} />
    </>
  );
}
