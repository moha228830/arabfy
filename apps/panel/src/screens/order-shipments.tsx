// The parcels of an order (spec 18.7): each with where it stands, what is in it, who carries it and the buttons the SERVER says it may
// press now. A parcel not yet sent can be split in two or joined to another; a parcel can be given a waybill by a carrier app. The panel
// works out nothing: the buttons are `shipmentActions`, the cash due of a parcel is the server's.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { AppsList } from '../api/apps-api.ts';
import type { OrderDetail } from '../api/sales-schemas.ts';
import type { Shipment } from '../api/shipping-schemas.ts';
import { named, pick, type MessageKey } from '../lib/i18n.ts';
import { formatMinor } from '../lib/money.ts';
import { splitParts } from '../lib/shipping-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

/** The parcels that still count: one the merchant cancelled (merged away) is not drawn. */
export const liveParcels = (order: OrderDetail): readonly Shipment[] => order.shipments.filter((s) => s.status !== 'cancelled');

/** The order is split, or can be: more than one parcel, or one not yet sent on an order that is still open. */
export function showsParcels(order: OrderDetail): boolean {
  const live = liveParcels(order);
  return live.length > 1 || (live.length === 1 && live[0]?.status === 'unfulfilled' && ['pending_confirmation', 'confirmed'].includes(order.status));
}

const ASKS: Readonly<Record<string, 'courier' | 'reason' | 'reason-required' | 'refund'>> = { ship: 'courier', fail: 'reason', back: 'refund', undeliver: 'reason-required', uncollect_cash: 'reason-required' };

export function OrderShipments({ order, onChanged }: { readonly order: OrderDetail; readonly onChanged: (order: OrderDetail) => void }): ReactElement {
  const { tr } = usePanel();
  const live = liveParcels(order);
  const drafts = live.filter((s) => s.status === 'unfulfilled');
  return (
    <section className="card" aria-label={tr('shp.parcels.title')}>
      <h2>{tr('shp.parcels.title')}</h2>
      <p className="hint">{tr(live.length > 1 ? 'shp.parcels.hint' : 'shp.parcels.one')}</p>
      {live.map((parcel) => (
        <Parcel key={`${parcel.id}|${String(order.version)}`} order={order} parcel={parcel} others={drafts.filter((d) => d.id !== parcel.id)} onChanged={onChanged} />
      ))}
    </section>
  );
}

function Parcel({ order, parcel, others, onChanged }: { readonly order: OrderDetail; readonly parcel: Shipment; readonly others: readonly Shipment[]; readonly onChanged: (order: OrderDetail) => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [open, setOpen] = useState<string | undefined>(undefined);
  const buttons = order.shipmentActions[parcel.id] ?? [];
  const sendable = ['unfulfilled', 'preparing', 'out_for_delivery', 'delivery_failed'].includes(parcel.status);
  const editable = parcel.status === 'unfulfilled' && ['pending_confirmation', 'confirmed'].includes(order.status);

  async function printLabel(): Promise<void> {
    const file = await action.run(() => api.parcels.label(store.id, order.id, parcel.id));
    if (file === undefined) return;
    const url = URL.createObjectURL(file);
    window.open(url, '_blank', 'noopener');
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  async function done(work: () => Promise<OrderDetail>, message: MessageKey): Promise<void> {
    const result = await action.run(work);
    if (result === undefined) return;
    setOpen(undefined);
    notify(tr(message));
    onChanged(result);
  }

  function press(which: string): void {
    action.clear();
    if (ASKS[which] === undefined) void done(() => api.parcels.act(store.id, order.id, parcel.id, which, {}), 'shp.parcel.done');
    else setOpen(open === which ? undefined : which);
  }

  const lines = parcel.lines.map((l) => ({ ...l, line: order.lines.find((x) => x.id === l.orderLineId) }));
  return (
    <article className="card parcel" aria-label={tr('shp.parcel.n', { n: parcel.number })}>
      <h3>
        {tr('shp.parcel.n', { n: parcel.number })} <span className={parcel.status === 'delivered' ? 'pill live' : parcel.status === 'delivery_failed' ? 'pill fail' : 'pill'}>{named(lang, 'shp.status.', parcel.status)}</span>
      </h3>
      <ul className="parcel-lines">
        {lines.map((l) => (
          <li key={l.orderLineId}>
            {l.line === undefined ? l.orderLineId : pick(lang, l.line.titleAr, l.line.titleEn)} × {l.quantity}
          </li>
        ))}
      </ul>
      <dl className="facts">
        {parcel.attempts === 0 ? null : (
          <div>
            <dt>{tr('order.attempts')}</dt>
            <dd>{parcel.attempts}</dd>
          </div>
        )}
        {parcel.courier.name === '' && parcel.courier.trackingNumber === '' ? null : (
          <div>
            <dt>{tr('order.courier')}</dt>
            <dd>{[parcel.courier.name, parcel.courier.trackingNumber].filter((p) => p !== '').join(' · ')}</dd>
          </div>
        )}
        {order.paymentMethod !== 'cod' ? null : (
          <div>
            <dt>{tr('shp.parcel.cash')}</dt>
            <dd dir="ltr">{parcel.cashCollected ? tr('shp.parcel.cash.in', { amount: formatMinor(parcel.dueMinor, order.currency, lang) }) : formatMinor(parcel.dueMinor, order.currency, lang)}</dd>
          </div>
        )}
        {parcel.waybill === '' ? null : (
          <div>
            <dt>{tr('shp.parcel.waybill')}</dt>
            <dd dir="ltr">
              {parcel.waybill}
              {parcel.labelUrl.startsWith('https://') ? (
                <>
                  {' '}
                  <a href={parcel.labelUrl} target="_blank" rel="noopener noreferrer">
                    {tr('shp.parcel.label')}
                  </a>
                </>
              ) : (
                <>
                  {' '}
                  <button type="button" className="link" disabled={action.busy} onClick={() => void printLabel()}>
                    {tr('shp.parcel.label.print')}
                  </button>
                </>
              )}
            </dd>
          </div>
        )}
      </dl>
      {buttons.length === 0 ? null : (
        <div role="group" className="row actions" aria-label={tr('shp.parcel.actions', { n: parcel.number })}>
          {buttons.map((which) => (
            <button key={which} type="button" className="bordered" disabled={action.busy} aria-expanded={open === which} onClick={() => press(which)}>
              {named(lang, 'shp.act.', which)}
            </button>
          ))}
        </div>
      )}
      {open === undefined ? null : <ParcelForm which={open} order={order} busy={action.busy} onSend={(body) => void done(() => api.parcels.act(store.id, order.id, parcel.id, open, body), 'shp.parcel.done')} onClose={() => setOpen(undefined)} />}
      {sendable ? <Waybill order={order} parcel={parcel} busy={action.busy} onRun={(work) => done(work, 'shp.parcel.done')} /> : null}
      {editable ? <SplitMerge order={order} parcel={parcel} others={others} busy={action.busy} onRun={(work) => done(work, 'shp.parcel.done')} /> : null}
      <ErrorNotice error={action.error} />
    </article>
  );
}

function ParcelForm({ which, order, busy, onSend, onClose }: { readonly which: string; readonly order: OrderDetail; readonly busy: boolean; readonly onSend: (body: { reason?: string; courierName?: string; trackingNumber?: string; refundedToCustomer?: boolean }) => void; readonly onClose: () => void }): ReactElement {
  const { tr, lang } = usePanel();
  const asks = ASKS[which];
  const [reason, setReason] = useState('');
  const [courierName, setCourierName] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [refunded, setRefunded] = useState(false);
  const [problem, setProblem] = useState(false);

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (asks === 'reason-required' && reason.trim() === '') {
      setProblem(true);
      return;
    }
    onSend({
      ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
      ...(courierName.trim() === '' ? {} : { courierName: courierName.trim() }),
      ...(trackingNumber.trim() === '' ? {} : { trackingNumber: trackingNumber.trim() }),
      ...(refunded ? { refundedToCustomer: true } : {}),
    });
  }

  return (
    <form className="card" aria-label={named(lang, 'shp.act.', which)} onSubmit={submit} noValidate>
      <h4>{named(lang, 'shp.act.', which)}</h4>
      {asks === 'courier' ? (
        <div className="field-pair">
          <TextField label={tr('order.courier.name')} value={courierName} onChange={setCourierName} />
          <TextField label={tr('order.courier.tracking')} value={trackingNumber} onChange={setTrackingNumber} dir="ltr" />
        </div>
      ) : (
        <TextField label={tr(asks === 'reason-required' ? 'order.reason.required' : 'order.reason.optional')} value={reason} onChange={(v) => { setReason(v); setProblem(false); }} invalid={problem} required={asks === 'reason-required'} />
      )}
      {asks === 'refund' && order.paymentStatus === 'collected' ? <CheckField label={tr('order.refund.tick')} checked={refunded} onChange={setRefunded} /> : null}
      {problem ? (
        <p className="notice error" role="alert">
          {tr('order.reason.missing')}
        </p>
      ) : null}
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>
          {tr('shp.parcel.confirm')}
        </button>
        <button type="button" className="bordered" onClick={onClose}>
          {tr('action.cancel')}
        </button>
      </div>
    </form>
  );
}

function Waybill({ order, parcel, busy, onRun }: { readonly order: OrderDetail; readonly parcel: Shipment; readonly busy: boolean; readonly onRun: (work: () => Promise<OrderDetail>) => Promise<void> }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  if (parcel.waybill !== '') {
    return (
      <div className="row" role="group" aria-label={tr('shp.parcel.waybill')}>
        <button type="button" className="bordered" disabled={busy} onClick={() => void onRun(() => api.parcels.refresh(store.id, order.id, parcel.id))}>
          {tr('shp.parcel.refresh')}
        </button>
        {['unfulfilled', 'preparing'].includes(parcel.status) ? (
          <button type="button" className="bordered danger" disabled={busy} onClick={() => void onRun(() => api.parcels.cancelWaybill(store.id, order.id, parcel.id))}>
            {tr('shp.parcel.waybill.cancel')}
          </button>
        ) : null}
      </div>
    );
  }
  return <NewWaybill order={order} parcel={parcel} busy={busy} onRun={onRun} />;
}

/** Asks for a waybill from one of the carrier apps the store has switched on. */
function NewWaybill({ order, parcel, busy, onRun }: { readonly order: OrderDetail; readonly parcel: Shipment; readonly busy: boolean; readonly onRun: (work: () => Promise<OrderDetail>) => Promise<void> }): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const loader = useLoad<AppsList>(() => api.apps.list(store.id), store.id);
  const [app, setApp] = useState('');
  const [problem, setProblem] = useState(false);
  const carriers = loader.load.state === 'ready' ? loader.load.data.apps.filter((a) => a.kind === 'shipping' && a.state === 'enabled') : [];
  if (loader.load.state === 'ready' && carriers.length === 0) return <p className="hint">{tr('shp.parcel.carrier.none')}</p>;
  return (
    <form className="row" aria-label={tr('shp.parcel.waybill.new')} onSubmit={(event) => { event.preventDefault(); if (app === '') setProblem(true); else void onRun(() => api.parcels.createWaybill(store.id, order.id, parcel.id, app)); }} noValidate>
      <SelectField label={tr('shp.parcel.carrier')} value={app} onChange={(v) => { setApp(v); setProblem(false); }} error={problem ? tr('shp.err.carrier') : undefined}>
        <option value="">{tr('shp.slot.choose')}</option>
        {carriers.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name[lang]}
          </option>
        ))}
      </SelectField>
      <button type="submit" className="bordered" disabled={busy}>
        {tr('shp.parcel.waybill.create')}
      </button>
    </form>
  );
}

function SplitMerge({ order, parcel, others, busy, onRun }: { readonly order: OrderDetail; readonly parcel: Shipment; readonly others: readonly Shipment[]; readonly busy: boolean; readonly onRun: (work: () => Promise<OrderDetail>) => Promise<void> }): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const [splitting, setSplitting] = useState(false);
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const [into, setInto] = useState('');
  const [problem, setProblem] = useState<MessageKey | undefined>(undefined);
  const held = Object.fromEntries(parcel.lines.map((l) => [l.orderLineId, l.quantity]));

  function split(event: FormEvent): void {
    event.preventDefault();
    const made = splitParts(typed, held);
    if (!made.ok) {
      setProblem(made.error);
      return;
    }
    void onRun(() => api.parcels.split(store.id, order.id, parcel.id, made.parts));
  }

  return (
    <div className="row" role="group" aria-label={tr('shp.parcel.edit')}>
      <button type="button" className="bordered" aria-expanded={splitting} disabled={busy} onClick={() => setSplitting(!splitting)}>
        {tr('shp.parcel.split')}
      </button>
      {others.length === 0 ? null : (
        <>
          <SelectField label={tr('shp.parcel.merge.into')} value={into} onChange={setInto}>
            <option value="">{tr('shp.slot.choose')}</option>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {tr('shp.parcel.n', { n: o.number })}
              </option>
            ))}
          </SelectField>
          <button type="button" className="bordered" disabled={busy || into === ''} onClick={() => void onRun(() => api.parcels.merge(store.id, order.id, parcel.id, into))}>
            {tr('shp.parcel.merge')}
          </button>
        </>
      )}
      {!splitting ? null : (
        <form className="card" aria-label={tr('shp.parcel.split')} onSubmit={split} noValidate>
          <p className="hint">{tr('shp.parcel.split.hint')}</p>
          {parcel.lines.map((l) => {
            const line = order.lines.find((x) => x.id === l.orderLineId);
            return <TextField key={l.orderLineId} label={`${line === undefined ? l.orderLineId : pick(lang, line.titleAr, line.titleEn)} (${tr('shp.parcel.split.max', { max: l.quantity })})`} value={typed[l.orderLineId] ?? ''} onChange={(v) => { setTyped((was) => ({ ...was, [l.orderLineId]: v })); setProblem(undefined); }} dir="ltr" inputMode="numeric" />;
          })}
          {problem === undefined ? null : (
            <p className="notice error" role="alert">
              {tr(problem)}
            </p>
          )}
          <button type="submit" className="primary" disabled={busy}>
            {tr('shp.parcel.split.go')}
          </button>
        </form>
      )}
    </div>
  );
}
