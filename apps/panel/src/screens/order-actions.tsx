// What the merchant may do with one order, as the SERVER says (`allowedActions`): a button for each, and for the
// ones that need more (a reason, the tick that the money went back, the stock choice, the courier) or that end
// something, a form that asks first. The panel never works out what an order may do; it draws the server's list.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { OrderDetail } from '../api/sales-schemas.ts';
import { formatMinor } from '../lib/money.ts';
import { EMPTY_FORM, actionBody, asksFirst, needsOf, problemOf, visibleActions, type ActionForm, type OrderAction } from '../lib/orders.ts';
import { usePanel } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useStore } from '../ui/context.tsx';

const PARCEL_ACTIONS: readonly OrderAction[] = ['prepare', 'ship', 'deliver', 'retry', 'fail', 'back'];

export function OrderActions({ order, role, onChanged, initialOpen }: { readonly order: OrderDetail; readonly role: string; readonly onChanged: (order: OrderDetail) => void; readonly initialOpen?: OrderAction }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [open, setOpen] = useState<OrderAction | undefined>(initialOpen);
  const action = useAction();
  // An order in more than one parcel moves by its parcels' own buttons (the card above): the order-wide delivery buttons would ask the server to move them all.
  const split = order.shipments.filter((p) => p.status !== 'cancelled').length > 1;
  const visible = visibleActions(order.allowedActions, role).filter((which) => !split || !PARCEL_ACTIONS.includes(which));

  async function send(which: OrderAction, body: ReturnType<typeof actionBody>): Promise<void> {
    const done = await action.run(() => api.orders.perform(store.id, order.id, which, body));
    if (done === undefined) return;
    setOpen(undefined);
    notify(tr('order.done'));
    onChanged(done);
  }

  function press(which: OrderAction): void {
    action.clear();
    const needs = needsOf(which, order);
    if (asksFirst(needs)) setOpen(which);
    else void send(which, {});
  }

  if (visible.length === 0) return <p className="hint">{tr('order.noActions')}</p>;
  const form = open !== undefined && visible.includes(open) ? open : undefined;
  return (
    <>
      <div role="group" className="row actions" aria-label={tr('order.actions')}>
        {visible.map((which, index) => (
          <button
            key={which}
            type="button"
            className={needsOf(which, order).confirm ? 'bordered danger' : index === 0 ? 'primary' : 'bordered'}
            disabled={action.busy}
            aria-expanded={form === which}
            onClick={() => press(which)}
          >
            {tr(`oaction.${which}`)}
          </button>
        ))}
      </div>
      {form === undefined ? <ErrorNotice error={action.error} /> : <ActionForm key={form} which={form} order={order} busy={action.busy} error={action.error} onSend={(body) => void send(form, body)} onClose={() => { setOpen(undefined); action.clear(); }} />}
    </>
  );
}

function ActionForm({ which, order, busy, error, onSend, onClose }: { readonly which: OrderAction; readonly order: OrderDetail; readonly busy: boolean; readonly error: unknown; readonly onSend: (body: ReturnType<typeof actionBody>) => void; readonly onClose: () => void }): ReactElement {
  const { tr, lang } = usePanel();
  const needs = needsOf(which, order);
  const [form, setForm] = useState<ActionForm>(EMPTY_FORM);
  const [problem, setProblem] = useState<'reason' | 'refund' | undefined>(undefined);
  const change = (patch: Partial<ActionForm>): void => {
    setForm((was) => ({ ...was, ...patch }));
    setProblem(undefined);
  };

  function submit(event: FormEvent): void {
    event.preventDefault();
    const missing = problemOf(needs, form);
    setProblem(missing);
    if (missing === undefined) onSend(actionBody(needs, form));
  }

  return (
    <form className="card" aria-label={tr(`oaction.${which}`)} onSubmit={submit} noValidate>
      <h2>{tr(`oaction.${which}`)}</h2>
      {needs.confirm ? <p className="hint">{tr('order.confirm.hint')}</p> : null}
      {needs.courier ? (
        <div className="field-pair">
          <TextField label={tr('order.courier.name')} value={form.courierName} onChange={(courierName) => change({ courierName })} />
          <TextField label={tr('order.courier.tracking')} value={form.trackingNumber} onChange={(trackingNumber) => change({ trackingNumber })} dir="ltr" />
        </div>
      ) : null}
      {needs.reason === 'none' ? null : (
        <TextField label={tr(needs.reason === 'required' ? 'order.reason.required' : 'order.reason.optional')} value={form.reason} onChange={(reason) => change({ reason })} required={needs.reason === 'required'} invalid={problem === 'reason'} />
      )}
      {needs.refund ? (
        <>
          <p>
            <strong dir="ltr">{tr('order.refund.amount', { amount: formatMinor(order.totalMinor, order.currency, lang) })}</strong>
          </p>
          <CheckField label={tr('order.refund.tick')} checked={form.refunded} onChange={(refunded) => change({ refunded })} />
        </>
      ) : null}
      {needs.restock ? <CheckField label={tr('order.restock')} checked={form.restock} onChange={(restock) => change({ restock })} /> : null}
      {problem === undefined ? null : (
        <p className="notice error" role="alert">
          {tr(problem === 'refund' ? 'order.refund.required' : 'order.reason.missing')}
        </p>
      )}
      <ErrorNotice error={error} />
      <div className="row">
        <button type="submit" className={needs.confirm ? 'danger' : 'primary'} disabled={busy}>
          {tr(`order.act.confirm.${which}`)}
        </button>
        <button type="button" className="bordered" onClick={onClose}>
          {tr('action.cancel')}
        </button>
      </div>
    </form>
  );
}
