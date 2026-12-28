// The returns of an order (spec 18.7): the merchant asks back some of what was delivered, decides, and records what came back, line by
// line, to the shelf or to the bin. The money goes back with the lines that came, by the server's own figure; the panel adds nothing up.
import { RefundDestination, type RefundTo } from './refund-destination.tsx';
import { useState, type FormEvent, type ReactElement } from 'react';
import type { OrderDetail } from '../api/sales-schemas.ts';
import type { Return } from '../api/shipping-schemas.ts';
import { named, pick, type MessageKey } from '../lib/i18n.ts';
import { formatMinor } from '../lib/money.ts';
import { receiveBody, returnBody } from '../lib/shipping-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

/** What was delivered of each line: the lines of the parcels that reached the shopper. */
export function deliveredOf(order: OrderDetail): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const parcel of order.shipments.filter((s) => s.status === 'delivered')) for (const l of parcel.lines) out[l.orderLineId] = (out[l.orderLineId] ?? 0) + l.quantity;
  return out;
}

/** Can the merchant ask something back: paid, still on the books, and something reached the shopper. */
export function mayReturn(order: OrderDetail): boolean {
  return order.paymentStatus === 'collected' && ['confirmed', 'completed'].includes(order.status) && Object.keys(deliveredOf(order)).length > 0;
}

export function OrderReturns({ order, onOrder }: { readonly order: OrderDetail; readonly onOrder: (order: OrderDetail) => void }): ReactElement | null {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad<readonly Return[]>(() => api.returns.list(store.id, order.id), `${store.id}|${order.id}|${String(order.version)}`);
  const changed = async (): Promise<void> => {
    loader.reload();
    onOrder(await api.orders.get(store.id, order.id));
  };
  return (
    <section className="card" aria-label={tr('rtn.title')}>
      <h2>{tr('rtn.title')}</h2>
      <Loaded loader={loader}>
        {(returns) => (
          <>
            {returns.length === 0 ? <p className="hint">{tr('rtn.empty')}</p> : returns.map((r) => <ReturnCard key={r.id} order={order} entry={r} onChanged={changed} />)}
            {mayReturn(order) ? <RequestForm order={order} onMade={changed} /> : <p className="hint">{tr('rtn.cannot')}</p>}
          </>
        )}
      </Loaded>
    </section>
  );
}

function RequestForm({ order, onMade }: { readonly order: OrderDetail; readonly onMade: () => Promise<void> }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const delivered = deliveredOf(order);
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const [reason, setReason] = useState('');
  const [shipping, setShipping] = useState(false);
  const [problem, setProblem] = useState<MessageKey | undefined>(undefined);
  const action = useAction();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = returnBody(typed, delivered, reason, shipping);
    if (!made.ok) {
      setProblem(made.error);
      return;
    }
    const saved = await action.run(() => api.returns.request(store.id, order.id, made.body));
    if (saved === undefined) return;
    notify(tr('rtn.asked'));
    setTyped({});
    setReason('');
    await onMade();
  }

  return (
    <form className="card" aria-label={tr('rtn.new')} onSubmit={(event) => void submit(event)} noValidate>
      <h3>{tr('rtn.new')}</h3>
      <p className="hint">{tr('rtn.new.hint')}</p>
      {order.lines
        .filter((l) => (delivered[l.id] ?? 0) > 0)
        .map((l) => (
          <TextField key={l.id} label={`${pick(lang, l.titleAr, l.titleEn)} (${tr('shp.parcel.split.max', { max: delivered[l.id] ?? 0 })})`} value={typed[l.id] ?? ''} onChange={(v) => { setTyped((was) => ({ ...was, [l.id]: v })); setProblem(undefined); }} dir="ltr" inputMode="numeric" />
        ))}
      <TextField label={tr('order.reason.optional')} value={reason} onChange={setReason} />
      <CheckField label={tr('rtn.shipping')} checked={shipping} onChange={setShipping} />
      {problem === undefined ? null : (
        <p className="notice error" role="alert">
          {tr(problem)}
        </p>
      )}
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('rtn.ask')}
      </button>
    </form>
  );
}

function ReturnCard({ order, entry, onChanged }: { readonly order: OrderDetail; readonly entry: Return; readonly onChanged: () => Promise<void> }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [note, setNote] = useState('');
  const [receiving, setReceiving] = useState(false);

  async function decide(approve: boolean): Promise<void> {
    const done = await action.run(() => (approve ? api.returns.approve(store.id, order.id, entry.id, note.trim()) : api.returns.refuse(store.id, order.id, entry.id, note.trim())));
    if (done === undefined) return;
    notify(tr(approve ? 'rtn.approved' : 'rtn.refused'));
    await onChanged();
  }

  return (
    <article className="card" aria-label={tr('rtn.n', { n: entry.number })}>
      <h3>
        {tr('rtn.n', { n: entry.number })} <span className={entry.status === 'received' ? 'pill live' : entry.status === 'refused' ? 'pill fail' : 'pill'}>{named(lang, 'rtn.status.', entry.status)}</span>
      </h3>
      {entry.reason === '' ? null : <p>{entry.reason}</p>}
      <ul>
        {entry.lines.map((l) => {
          const line = order.lines.find((x) => x.id === l.orderLineId);
          return (
            <li key={l.orderLineId}>
              {line === undefined ? l.orderLineId : pick(lang, line.titleAr, line.titleEn)} × {l.quantity}
              {l.receivedQuantity === null ? '' : ` · ${tr('rtn.came', { n: l.receivedQuantity })} · ${named(lang, 'rtn.disp.', l.disposition ?? '')}`}
            </li>
          );
        })}
      </ul>
      {entry.decisionNote === '' ? null : <p className="hint">{entry.decisionNote}</p>}
      {entry.status !== 'received' ? null : (
        <p>
          <strong dir="ltr">{tr('rtn.refunded', { amount: formatMinor(entry.refundedMinor, order.currency, lang) })}</strong>
        </p>
      )}
      {entry.status === 'requested' ? (
        <>
          <TextField label={tr('rtn.note')} value={note} onChange={setNote} />
          <div className="row">
            <button type="button" className="primary" disabled={action.busy} onClick={() => void decide(true)}>
              {tr('rtn.approve')}
            </button>
            <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void decide(false)}>
              {tr('rtn.refuse')}
            </button>
          </div>
        </>
      ) : null}
      {entry.status === 'approved' ? (
        <>
          <button type="button" className="primary" aria-expanded={receiving} onClick={() => setReceiving(!receiving)}>
            {tr('rtn.receive')}
          </button>
          {receiving ? <ReceiveForm order={order} entry={entry} onDone={onChanged} /> : null}
        </>
      ) : null}
      <ErrorNotice error={action.error} />
    </article>
  );
}

function ReceiveForm({ order, entry, onDone }: { readonly order: OrderDetail; readonly entry: Return; readonly onDone: () => Promise<void> }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const asked = Object.fromEntries(entry.lines.map((l) => [l.orderLineId, l.quantity]));
  const [typed, setTyped] = useState<Readonly<Record<string, { readonly quantity: string; readonly disposition: 'restock' | 'write_off' }>>>(() => Object.fromEntries(entry.lines.map((l) => [l.orderLineId, { quantity: String(l.quantity), disposition: 'restock' as const }])));
  const [problem, setProblem] = useState<MessageKey | undefined>(undefined);
  const [refundTo, setRefundTo] = useState<RefundTo>('original');
  const action = useAction();
  const set = (lineId: string, patch: Partial<{ quantity: string; disposition: 'restock' | 'write_off' }>): void => {
    setTyped((was) => ({ ...was, [lineId]: { quantity: '', disposition: 'restock', ...was[lineId], ...patch } }));
    setProblem(undefined);
  };

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = receiveBody(typed, asked);
    if (!made.ok) {
      setProblem(made.error);
      return;
    }
    const saved = await action.run(() => api.returns.receive(store.id, order.id, entry.id, { ...made.body, ...(refundTo === 'gift_card' ? { refundTo } : {}) }));
    if (saved === undefined) return;
    notify(tr('rtn.received'));
    await onDone();
  }

  return (
    <form className="card" aria-label={tr('rtn.receive')} onSubmit={(event) => void submit(event)} noValidate>
      <p className="hint">{tr('rtn.receive.hint')}</p>
      {entry.lines.map((l) => {
        const line = order.lines.find((x) => x.id === l.orderLineId);
        const name = line === undefined ? l.orderLineId : pick(lang, line.titleAr, line.titleEn);
        return (
          <div className="field-pair" key={l.orderLineId} role="group" aria-label={name}>
            <TextField label={`${name} (${tr('shp.parcel.split.max', { max: l.quantity })})`} value={typed[l.orderLineId]?.quantity ?? ''} onChange={(quantity) => set(l.orderLineId, { quantity })} dir="ltr" inputMode="numeric" />
            <SelectField label={tr('rtn.disp')} value={typed[l.orderLineId]?.disposition ?? 'restock'} onChange={(v) => set(l.orderLineId, { disposition: v === 'write_off' ? 'write_off' : 'restock' })}>
              <option value="restock">{tr('rtn.disp.restock')}</option>
              <option value="write_off">{tr('rtn.disp.write_off')}</option>
            </SelectField>
          </div>
        );
      })}
      {problem === undefined ? null : (
        <p className="notice error" role="alert">
          {tr(problem)}
        </p>
      )}
      <ErrorNotice error={action.error} />
      <RefundDestination orderId={order.id} value={refundTo} onChange={setRefundTo} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('rtn.receive.go')}
      </button>
    </form>
  );
}
