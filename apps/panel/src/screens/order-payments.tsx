// The «المدفوعات» section of an order (spec 18.3): the rows of its payment ledger (what moved, how much, when, by whom),
// what can still go back, and the refund by lines for a collected payment. The server decides every amount: a line is
// refunded at its unit price, the refundable amount is the server's, and refunding all of it is cancel or return.
import { RefundDestination, type RefundTo } from './refund-destination.tsx';
import { useState, type ReactElement } from 'react';
import type { OrderDetail, PaymentLedger } from '../api/sales-schemas.ts';
import { named, pick } from '../lib/i18n.ts';
import { digitsOf, formatMinor, majorToMinor, minorToMajor, normaliseNumber } from '../lib/money.ts';
import { refundOfUnits, shippingCapOf } from '../lib/refund-share.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function OrderPayments({ order }: { readonly order: OrderDetail }): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const loader = useLoad<PaymentLedger>(() => api.orders.payments(store.id, order.id), `${store.id}|${order.id}|${String(order.version)}|${order.paymentStatus}`);
  const when = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  return (
    <section className="card" aria-label={tr('pay.title')}>
      <h2>{tr('pay.title')}</h2>
      <Loaded loader={loader}>
        {(ledger) => (
          <>
            {ledger.entries.length === 0 ? (
              <p className="hint">{tr('pay.empty')}</p>
            ) : (
              <div className="table-wrap">
                <table aria-label={tr('pay.table')}>
                  <thead>
                    <tr>
                      <th scope="col">{tr('pay.col.kind')}</th>
                      <th scope="col">{tr('pay.col.amount')}</th>
                      <th scope="col">{tr('pay.col.at')}</th>
                      <th scope="col">{tr('pay.col.who')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ledger.entries.map((entry) => (
                      <tr key={entry.id}>
                        <td>{named(lang, 'pay.kind.', entry.kind)}</td>
                        <td dir="ltr">{formatMinor(entry.amountMinor, entry.currency, lang)}</td>
                        <td>{when.format(new Date(entry.at))}</td>
                        <td>{named(lang, 'actor.', entry.actor.kind)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {order.paymentStatus === 'collected' ? (
              <>
                <p>
                  <strong dir="ltr">{tr('pay.refundable', { amount: formatMinor(ledger.refundableMinor, ledger.currency, lang) })}</strong>
                </p>
                <p className="hint">{tr('pay.rule')}</p>
                <RefundForm order={order} ledger={ledger} onDone={loader.reload} />
              </>
            ) : null}
            <RefundList order={order} ledger={ledger} />
          </>
        )}
      </Loaded>
    </section>
  );
}

function remainingOf(ledger: PaymentLedger, lineId: string, quantity: number): number {
  const done = ledger.refunds.flatMap((r) => r.lines).filter((l) => l.lineId === lineId).reduce((sum, l) => sum + l.quantity, 0);
  return Math.max(0, quantity - done);
}

function RefundForm({ order, ledger, onDone }: { readonly order: OrderDetail; readonly ledger: PaymentLedger; readonly onDone: () => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [quantities, setQuantities] = useState<Readonly<Record<string, string>>>({});
  const [restock, setRestock] = useState<Readonly<Record<string, boolean>>>({});
  const [shipping, setShipping] = useState('');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<'none' | 'bad' | undefined>(undefined);
  const [refundTo, setRefundTo] = useState<RefundTo>('original');
  const digits = digitsOf(order.currency);
  const shippedBefore = ledger.refunds.reduce((sum, r) => sum + BigInt(r.shippingMinor), 0n);
  const shippingLeft = (shippingCapOf(order) - shippedBefore).toString();

  const asked = order.lines.map((line) => {
    const text = normaliseNumber(quantities[line.id] ?? '');
    return { line, quantity: text === '' ? 0 : /^[0-9]+$/u.test(text) ? Number(text) : Number.NaN, max: remainingOf(ledger, line.id, line.quantity) };
  });
  const shippingMinor = shipping.trim() === '' ? '0' : majorToMinor(shipping, digits);
  const total = shippingMinor === undefined ? undefined : asked.reduce((sum, a) => sum + (Number.isInteger(a.quantity) ? refundOfUnits(order, a.line, a.line.quantity - a.max, a.quantity) : 0n), BigInt(shippingMinor));

  async function submit(): Promise<void> {
    const chosen = asked.filter((a) => a.quantity !== 0);
    const wrong = shippingMinor === undefined || chosen.some((a) => !Number.isInteger(a.quantity) || a.quantity < 1 || a.quantity > a.max) || BigInt(shippingMinor) > BigInt(shippingLeft);
    if (chosen.length === 0 || wrong) {
      setProblem(chosen.length === 0 ? 'none' : 'bad');
      return;
    }
    setProblem(undefined);
    const done = await action.run(() =>
      api.orders.refund(store.id, order.id, {
        lines: chosen.map((a) => ({ lineId: a.line.id, quantity: a.quantity, restock: restock[a.line.id] === true })),
        ...(shippingMinor === '0' ? {} : { shippingMinor }),
        ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
        ...(refundTo === 'gift_card' ? { refundTo } : {}),
      }),
    );
    if (done === undefined) return;
    setQuantities({});
    setRestock({});
    setShipping('');
    setReason('');
    notify(tr('pay.refund.done'));
    onDone();
  }

  return (
    <form
      className="card"
      aria-label={tr('pay.refund.title')}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3>{tr('pay.refund.title')}</h3>
      {asked.map(({ line, max }) => {
        const item = pick(lang, line.titleAr, line.titleEn);
        return (
          <div className="field-pair" key={line.id}>
            <TextField
              label={tr('pay.refund.qty', { item, max })}
              value={quantities[line.id] ?? ''}
              onChange={(value) => {
                setQuantities((was) => ({ ...was, [line.id]: value }));
                setProblem(undefined);
              }}
              inputMode="numeric"
              disabled={max === 0}
              dir="ltr"
            />
            <CheckField label={tr('pay.refund.restock', { item })} checked={restock[line.id] === true} onChange={(checked) => setRestock((was) => ({ ...was, [line.id]: checked }))} />
          </div>
        );
      })}
      <TextField
        label={tr('pay.refund.shipping', { max: minorToMajor(shippingLeft, digits) })}
        value={shipping}
        onChange={(value) => {
          setShipping(value);
          setProblem(undefined);
        }}
        inputMode="decimal"
        dir="ltr"
        disabled={BigInt(shippingLeft) === 0n}
      />
      <TextField label={tr('pay.refund.reason')} value={reason} onChange={setReason} maxLength={500} />
      <RefundDestination orderId={order.id} value={refundTo} onChange={setRefundTo} />
      {total === undefined || total === 0n ? null : (
        <p>
          <strong dir="ltr">{tr('pay.refund.total', { amount: formatMinor(total.toString(), order.currency, lang) })}</strong>
        </p>
      )}
      {problem === undefined ? null : (
        <p className="notice error" role="alert">
          {tr(problem === 'none' ? 'pay.refund.none' : 'pay.refund.bad')}
        </p>
      )}
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('pay.refund.send')}
      </button>
    </form>
  );
}

function RefundList({ order, ledger }: { readonly order: OrderDetail; readonly ledger: PaymentLedger }): ReactElement | null {
  const { tr, lang } = usePanel();
  if (ledger.refunds.length === 0) return null;
  return (
    <>
      <h3>{tr('pay.refunds')}</h3>
      <ul className="plain" aria-label={tr('pay.refunds')}>
        {ledger.refunds.map((refund) => (
          <li key={refund.id}>
            <strong dir="ltr">{formatMinor(refund.amountMinor, ledger.currency, lang)}</strong>
            {refund.lines.map((l) => {
              const line = order.lines.find((o) => o.id === l.lineId);
              return (
                <span key={l.lineId}>
                  {' · '}
                  {tr('pay.refunds.lines', { quantity: l.quantity, item: line === undefined ? l.lineId : pick(lang, line.titleAr, line.titleEn) })}
                  {l.restock ? ` (${tr('pay.refunds.restocked')})` : ''}
                </span>
              );
            })}
            {BigInt(refund.shippingMinor) > 0n ? ` · ${tr('pay.refunds.shipping', { amount: formatMinor(refund.shippingMinor, ledger.currency, lang) })}` : ''}
            {refund.reason === '' ? '' : ` · ${refund.reason}`}
          </li>
        ))}
      </ul>
    </>
  );
}
