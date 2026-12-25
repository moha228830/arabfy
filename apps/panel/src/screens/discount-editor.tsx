// The form that makes or changes a discount (spec 10.2, 18.6): a code or an automatic one, its kind (percent, fixed
// amount, free shipping, buy X get Y), what it covers, the conditions and the days it works. It sends only what
// differs from a plain coupon, and the server checks everything again.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Segment } from '../api/customers-api.ts';
import type { Coupon } from '../api/sales-schemas.ts';
import { DISCOUNT_KINDS, DISCOUNT_SCOPES, EMPTY_DISCOUNT, discountBody, type DiscountField, type DiscountForm, type DiscountKind, type DiscountScope } from '../lib/discount-forms.ts';
import { named, pick, type MessageKey } from '../lib/i18n.ts';
import { digitsOf, minorToMajor } from '../lib/money.ts';
import { percentText } from '../lib/sales-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const day = (iso: string | null): string => (iso === null ? '' : iso.slice(0, 10));
const kindOf = (kind: string): DiscountKind => DISCOUNT_KINDS.find((k) => k === kind) ?? 'percent';
const scopeOf = (scope: string): DiscountScope => DISCOUNT_SCOPES.find((s) => s === scope) ?? 'order';

export function formOfDiscount(coupon: Coupon | undefined, digits: number): DiscountForm {
  if (coupon === undefined) return EMPTY_DISCOUNT;
  return {
    code: coupon.code ?? '',
    title: coupon.title,
    kind: kindOf(coupon.kind),
    percent: percentText(coupon.percent ?? ''),
    amount: coupon.amountMinor === null ? '' : minorToMajor(coupon.amountMinor, digits),
    buyQuantity: coupon.buyQuantity === null ? '' : String(coupon.buyQuantity),
    getQuantity: coupon.getQuantity === null ? '' : String(coupon.getQuantity),
    getPercent: coupon.getPercent === null || percentText(coupon.getPercent) === '100' ? '' : percentText(coupon.getPercent),
    scope: scopeOf(coupon.scope),
    scopeIds: coupon.scopeIds,
    automatic: coupon.automatic,
    combinable: coupon.combinable,
    active: coupon.active,
    maxUses: coupon.maxUses === null ? '' : String(coupon.maxUses),
    starts: day(coupon.startsAt),
    expires: day(coupon.expiresAt),
    minSubtotal: coupon.minSubtotalMinor === null ? '' : minorToMajor(coupon.minSubtotalMinor, digits),
    minQuantity: coupon.minQuantity === null ? '' : String(coupon.minQuantity),
    firstOrderOnly: coupon.firstOrderOnly,
    segmentId: coupon.segmentId ?? '',
    perCustomerLimit: coupon.perCustomerLimit === null ? '' : String(coupon.perCustomerLimit),
  };
}

export function DiscountEditor({ coupon, onSaved }: { readonly coupon: Coupon | undefined; readonly onSaved: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const [form, setForm] = useState<DiscountForm>(() => formOfDiscount(coupon, digitsOf(store.currency)));
  const [errors, setErrors] = useState<Readonly<Partial<Record<DiscountField, MessageKey>>>>({});
  const action = useAction();
  const change = (patch: Partial<DiscountForm>): void => {
    setForm((was) => ({ ...was, ...patch }));
    setErrors({});
  };
  const say = (field: DiscountField): string | undefined => {
    const key = errors[field];
    return key === undefined ? undefined : tr(key);
  };

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = discountBody(form, store.currency);
    if (!made.ok) {
      setErrors(made.errors);
      return;
    }
    const saved = await action.run(() => (coupon === undefined ? api.coupons.create(store.id, made.body) : api.coupons.update(store.id, coupon.id, made.body)));
    if (saved === undefined) return;
    notify(tr(coupon === undefined ? 'coupons.created' : 'coupons.saved'));
    if (coupon === undefined) setForm(EMPTY_DISCOUNT);
    onSaved();
  }

  const title = tr(coupon === undefined ? 'coupons.new' : 'coupons.edit');
  return (
    <form className="card" aria-label={title} onSubmit={(event) => void submit(event)} noValidate>
      <h3>{title}</h3>
      <CheckField label={tr('discounts.automatic')} checked={form.automatic} onChange={(automatic) => change({ automatic })} />
      <div className="field-pair">
        {form.automatic ? null : <TextField label={tr('coupons.code')} value={form.code} onChange={(code) => change({ code })} dir="ltr" error={say('code')} required />}
        <TextField label={tr('discounts.name')} value={form.title} onChange={(next) => change({ title: next })} hint={tr('discounts.name.hint')} error={say('title')} maxLength={200} required={form.automatic} />
      </div>
      <SelectField label={tr('coupons.kind')} value={form.kind} onChange={(kind) => change({ kind: kindOf(kind) })}>
        {DISCOUNT_KINDS.map((kind) => (
          <option key={kind} value={kind}>
            {named(lang, 'coupons.kind.', kind)}
          </option>
        ))}
      </SelectField>
      <KindFields form={form} change={change} say={say} currency={store.currency} />
      <Scope form={form} change={change} say={say} />
      <fieldset className="card-inner">
        <legend>{tr('discounts.conditions')}</legend>
        <div className="field-pair">
          <TextField label={tr('discounts.minSubtotal')} value={form.minSubtotal} onChange={(minSubtotal) => change({ minSubtotal })} dir="ltr" inputMode="decimal" hint={tr('money.hint', { currency: store.currency })} error={say('minSubtotal')} />
          <TextField label={tr('discounts.minQuantity')} value={form.minQuantity} onChange={(minQuantity) => change({ minQuantity })} dir="ltr" inputMode="numeric" error={say('minQuantity')} />
        </div>
        <CheckField label={tr('discounts.firstOrderOnly')} checked={form.firstOrderOnly} onChange={(firstOrderOnly) => change({ firstOrderOnly })} />
        <SegmentPick value={form.segmentId} onChange={(segmentId) => change({ segmentId })} />
        <div className="field-pair">
          <TextField label={tr('coupons.maxUses')} value={form.maxUses} onChange={(maxUses) => change({ maxUses })} dir="ltr" inputMode="numeric" hint={tr('coupons.maxUses.hint')} error={say('maxUses')} />
          <TextField label={tr('discounts.perCustomer')} value={form.perCustomerLimit} onChange={(perCustomerLimit) => change({ perCustomerLimit })} dir="ltr" inputMode="numeric" error={say('perCustomerLimit')} />
        </div>
        <div className="field-pair">
          <TextField label={tr('discounts.starts')} value={form.starts} onChange={(starts) => change({ starts })} dir="ltr" inputMode="numeric" placeholder={tr('coupons.expires.placeholder')} maxLength={10} hint={tr('discounts.starts.hint')} error={say('starts')} />
          {/* Written, not picked: a day picker is drawn in the browser's language, which may not be the panel's. */}
          <TextField label={tr('coupons.expires')} value={form.expires} onChange={(expires) => change({ expires })} dir="ltr" inputMode="numeric" placeholder={tr('coupons.expires.placeholder')} maxLength={10} hint={tr('coupons.expires.hint')} error={say('expires')} />
        </div>
      </fieldset>
      <CheckField label={tr('discounts.combinable')} checked={form.combinable} onChange={(combinable) => change({ combinable })} />
      <p className="hint">{tr('discounts.combinable.hint')}</p>
      <CheckField label={tr('discounts.active')} checked={form.active} onChange={(active) => change({ active })} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr(coupon === undefined ? 'coupons.create' : 'coupons.save')}
      </button>
    </form>
  );
}

type Say = (field: DiscountField) => string | undefined;
type Change = (patch: Partial<DiscountForm>) => void;

function KindFields({ form, change, say, currency }: { readonly form: DiscountForm; readonly change: Change; readonly say: Say; readonly currency: string }): ReactElement | null {
  const { tr } = usePanel();
  if (form.kind === 'percent') return <TextField label={tr('coupons.percent')} value={form.percent} onChange={(percent) => change({ percent })} dir="ltr" inputMode="decimal" error={say('value')} required />;
  if (form.kind === 'fixed') return <TextField label={tr('coupons.amount')} value={form.amount} onChange={(amount) => change({ amount })} dir="ltr" inputMode="decimal" hint={tr('money.hint', { currency })} error={say('value')} required />;
  if (form.kind === 'free_shipping') return null;
  return (
    <>
      <div className="field-pair">
        <TextField label={tr('discounts.buy')} value={form.buyQuantity} onChange={(buyQuantity) => change({ buyQuantity })} dir="ltr" inputMode="numeric" error={say('buy')} required />
        <TextField label={tr('discounts.get')} value={form.getQuantity} onChange={(getQuantity) => change({ getQuantity })} dir="ltr" inputMode="numeric" error={say('get')} required />
      </div>
      <TextField label={tr('discounts.getPercent')} value={form.getPercent} onChange={(getPercent) => change({ getPercent })} dir="ltr" inputMode="decimal" hint={tr('discounts.getPercent.hint')} error={say('getPercent')} />
    </>
  );
}

/** What the discount covers: the whole order, or chosen collections or products (the lists are the store's own). */
function Scope({ form, change, say }: { readonly form: DiscountForm; readonly change: Change; readonly say: Say }): ReactElement {
  const { lang, tr } = usePanel();
  return (
    <>
      <SelectField label={tr('discounts.scope')} value={form.scope} onChange={(scope) => change({ scope: scopeOf(scope), scopeIds: [] })}>
        {DISCOUNT_SCOPES.map((scope) => (
          <option key={scope} value={scope}>
            {named(lang, 'discounts.scope.', scope)}
          </option>
        ))}
      </SelectField>
      {form.scope === 'order' ? null : <ScopeList key={form.scope} form={form} change={change} say={say} />}
    </>
  );
}

function ScopeList({ form, change, say }: { readonly form: DiscountForm; readonly change: Change; readonly say: Say }): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const options = useLoad<readonly { readonly id: string; readonly label: string }[]>(
    async () =>
      form.scope === 'collections'
        ? (await api.collections.list(store.id)).map((c) => ({ id: c.id, label: pick(lang, c.titleAr, c.titleEn) }))
        : (await api.products.list(store.id, { limit: 100 })).items.map((p) => ({ id: p.id, label: pick(lang, p.titleAr, p.titleEn) })),
    `scope|${store.id}|${form.scope}`,
  );
  const list = options.load.state === 'ready' ? options.load.data : [];
  const toggle = (id: string, on: boolean): void => change({ scopeIds: on ? [...form.scopeIds, id] : form.scopeIds.filter((x) => x !== id) });
  const problem = say('scope');
  return (
    <fieldset className="card-inner">
      <legend>{tr('discounts.scope.pick')}</legend>
      {list.length === 0 && options.load.state === 'ready' ? <p className="hint">{tr('discounts.scope.none')}</p> : null}
      {list.map((option) => (
        <CheckField key={option.id} label={option.label} checked={form.scopeIds.includes(option.id)} onChange={(on) => toggle(option.id, on)} />
      ))}
      {problem === undefined ? null : (
        <p className="field-error" role="alert">
          {problem}
        </p>
      )}
    </fieldset>
  );
}

function SegmentPick({ value, onChange }: { readonly value: string; readonly onChange: (id: string) => void }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  // A member without the customers' scope has no segments to name: the list is then empty, not an error on this form.
  const segments = useLoad<readonly Segment[]>(() => api.segments.list(store.id).catch(() => []), `segments|${store.id}`);
  const list = segments.load.state === 'ready' ? segments.load.data : [];
  return (
    <SelectField label={tr('discounts.segment')} value={value} onChange={onChange}>
      <option value="">{tr('discounts.segment.any')}</option>
      {list.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </SelectField>
  );
}
