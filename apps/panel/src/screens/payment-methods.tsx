// The payment methods of the store (spec 18.3): for each method a switch, the smallest and the largest order total it is
// offered for, and for cash on delivery its fee. The card waits for a payment gateway (m20) and cannot be switched on.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { AppsList } from '../api/apps-api.ts';
import type { PaymentMethod, PaymentMethods } from '../api/payments-api.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { hashOf } from '../lib/router.ts';
import { formOf, methodsBody, type MethodErrors, type MethodForm } from '../lib/payment-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const NAMES = { cod: 'pmethod.cod', manual: 'pmethod.manual', card: 'pmethod.card' } as const satisfies Readonly<Record<string, MessageKey>>;
const nameOf = (method: string): MessageKey | undefined => (method === 'cod' || method === 'manual' || method === 'card' ? NAMES[method] : undefined);

export function PaymentMethodsSection(): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const loader = useLoad<PaymentMethods>(() => api.payments.methods(store.id), store.id);
  return (
    <>
      <GatewayCard />
      <Loaded loader={loader}>{(current) => <Methods current={current} onSaved={loader.set} />}</Loaded>
    </>
  );
}

/** Which gateway takes the card for this store, with the way to the Apps screen to install or change it (spec 18.4). */
function GatewayCard(): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const loader = useLoad<AppsList>(() => api.apps.list(store.id), `gateway-${store.id}`);
  const found = loader.load.state === 'ready' ? loader.load.data.apps.find((a) => a.kind === 'payment' && a.state !== 'not_installed') : undefined;
  return (
    <section className="card" aria-label={tr('pmethods.gateway.title')} data-gateway={found?.id ?? 'none'}>
      <h2>{tr('pmethods.gateway.title')}</h2>
      <p>{found === undefined ? tr('pmethods.gateway.none') : tr('pmethods.gateway.is', { name: found.name[lang], state: tr(`apps.state.${found.state}`) })}</p>
      <a className="bordered button" href={hashOf({ screen: 'apps', storeId: store.id })}>
        {tr('pmethods.gateway.open')}
      </a>
    </section>
  );
}

function Methods({ current, onSaved }: { readonly current: PaymentMethods; readonly onSaved: (saved: PaymentMethods) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [forms, setForms] = useState<readonly MethodForm[]>(() => current.methods.map((m) => formOf(m, store.currency)));
  const [errors, setErrors] = useState<MethodErrors>({});
  const action = useAction();
  const change = (method: string, patch: Partial<MethodForm>): void => {
    setForms((was) => was.map((f) => (f.method === method ? { ...f, ...patch } : f)));
    setErrors({});
  };

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    // The card is not sent while it waits for a gateway: there is nothing in it to change.
    const sendable = forms.filter((f) => current.methods.find((m) => m.method === f.method)?.needsGateway !== true);
    const made = methodsBody(sendable, store.currency);
    if (!made.ok) {
      setErrors(made.errors);
      return;
    }
    const saved = await action.run(() => api.payments.save(store.id, made.body));
    if (saved === undefined) return;
    notify(tr('pmethods.saved'));
    setForms(saved.methods.map((m) => formOf(m, store.currency)));
    onSaved(saved);
  }

  return (
    <form className="card" aria-label={tr('pmethods.title')} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{tr('pmethods.title')}</h2>
      <p className="hint">{tr('pmethods.hint')}</p>
      {current.methods.map((method) => {
        const form = forms.find((f) => f.method === method.method);
        return form === undefined ? null : <MethodCard key={method.method} method={method} form={form} errors={errors[method.method] ?? {}} currency={store.currency} onChange={(patch) => change(method.method, patch)} />;
      })}
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('pmethods.save')}
      </button>
    </form>
  );
}

function MethodCard(props: {
  readonly method: PaymentMethod;
  readonly form: MethodForm;
  readonly errors: Readonly<Partial<Record<'min' | 'max' | 'fee', MessageKey>>>;
  readonly currency: string;
  readonly onChange: (patch: Partial<MethodForm>) => void;
}): ReactElement {
  const { tr } = usePanel();
  const { method, form, errors, currency, onChange } = props;
  const name = nameOf(method.method);
  const title = name === undefined ? method.method : tr(name);
  const say = (key: MessageKey | undefined): string | undefined => (key === undefined ? undefined : tr(key));
  return (
    <fieldset className="method" data-method={method.method}>
      <legend>{title}</legend>
      <CheckField label={tr('pmethods.enabled')} checked={form.enabled} disabled={method.needsGateway} onChange={(enabled) => onChange({ enabled })} />
      {method.needsGateway ? (
        <p className="hint">{tr('pmethods.card.note')}</p>
      ) : (
        <>
          {method.method === 'manual' ? <p className="hint">{tr('pmethods.manual.note')}</p> : null}
          <div className="field-pair">
            <TextField label={tr('pmethods.min')} value={form.min} onChange={(min) => onChange({ min })} dir="ltr" inputMode="decimal" hint={tr('pmethods.limit.hint')} error={say(errors.min)} />
            <TextField label={tr('pmethods.max')} value={form.max} onChange={(max) => onChange({ max })} dir="ltr" inputMode="decimal" hint={tr('pmethods.limit.hint')} error={say(errors.max)} />
          </div>
          {method.method === 'cod' ? (
            <TextField label={tr('pmethods.fee')} value={form.fee} onChange={(fee) => onChange({ fee })} dir="ltr" inputMode="decimal" hint={`${tr('pmethods.fee.hint')} ${tr('money.hint', { currency })}`} error={say(errors.fee)} />
          ) : null}
        </>
      )}
    </fieldset>
  );
}
