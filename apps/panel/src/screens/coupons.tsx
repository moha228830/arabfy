// Coupons (spec 10.1): a code that takes a percent or a fixed amount off, with a limit on uses and an end day.
// The same form makes one and changes one. A coupon that orders have used cannot be deleted (the server says so
// in its own words); giving it an end day is the way to stop it.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Coupon } from '../api/sales-schemas.ts';
import { named, type Lang, type MessageKey } from '../lib/i18n.ts';
import { digitsOf, formatMinor, minorToMajor } from '../lib/money.ts';
import { cursorPages } from '../lib/paging.ts';
import { couponBody, percentText, type CouponForm } from '../lib/sales-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { SelectField, TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const PAGE = 100;

export function CouponsSection(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const [pages, setPages] = useState(1);
  const coupons = useLoad(() => cursorPages(pages, (cursor) => api.coupons.list(store.id, { limit: PAGE, ...(cursor === undefined ? {} : { cursor }) })), `${store.id}|${String(pages)}`);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  return (
    <section aria-labelledby="coupons-title">
      <h2 id="coupons-title" className="section-title">
        {tr('coupons.title')}
      </h2>
      <Loaded loader={coupons}>
        {(list) => (
          <>
            {list.items.length === 0 ? <Empty title={tr('coupons.empty')} /> : <CouponTable coupons={list.items} chosen={chosen} onChoose={setChosen} onDeleted={coupons.reload} />}
            {list.more ? (
              <button type="button" className="bordered" onClick={() => setPages((n) => n + 1)}>
                {tr('products.more')}
              </button>
            ) : null}
            {list.items.map((coupon) => (coupon.id === chosen ? <CouponEditor key={coupon.id} coupon={coupon} onSaved={() => { setChosen(undefined); coupons.reload(); }} /> : null))}
          </>
        )}
      </Loaded>
      <CouponEditor coupon={undefined} onSaved={coupons.reload} />
    </section>
  );
}

function valueOf(coupon: Coupon, currency: string, lang: Lang, say: (key: MessageKey, gaps: Record<string, string>) => string): string {
  if (coupon.kind === 'percent') return say('coupons.value.percent', { value: percentText(coupon.percent ?? '') });
  return coupon.amountMinor === null ? '' : formatMinor(coupon.amountMinor, currency, lang);
}

function CouponTable({ coupons, chosen, onChoose, onDeleted }: { readonly coupons: readonly Coupon[]; readonly chosen: string | undefined; readonly onChoose: (id: string | undefined) => void; readonly onDeleted: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();

  async function remove(coupon: Coupon): Promise<void> {
    if (!(await confirm.ask(tr('coupons.delete.confirm')))) return;
    const done = await action.run(async () => {
      await api.coupons.remove(store.id, coupon.id);
      return true;
    });
    if (done === undefined) return;
    notify(tr('coupons.deleted'));
    onDeleted();
  }

  return (
    <>
      {confirm.dialog}
      <ErrorNotice error={action.error} />
      <div className="table-wrap">
        <table aria-label={tr('coupons.table')}>
          <thead>
            <tr>
              <th scope="col">{tr('coupons.col.code')}</th>
              <th scope="col">{tr('coupons.col.value')}</th>
              <th scope="col">{tr('coupons.col.used')}</th>
              <th scope="col">{tr('coupons.col.expires')}</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {coupons.map((coupon) => (
              <tr key={coupon.id}>
                <td dir="ltr">{coupon.code}</td>
                <td>{valueOf(coupon, store.currency, lang, tr)}</td>
                <td>{coupon.maxUses === null ? tr('coupons.used.open', { used: coupon.usedCount }) : tr('coupons.used', { used: coupon.usedCount, max: coupon.maxUses })}</td>
                <td dir="ltr">{coupon.expiresAt === null ? tr('coupons.never') : coupon.expiresAt.slice(0, 10)}</td>
                <td>
                  <div className="row">
                    <button type="button" className="bordered" aria-pressed={coupon.id === chosen} onClick={() => onChoose(coupon.id === chosen ? undefined : coupon.id)}>
                      {tr('coupons.choose')}
                    </button>
                    <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove(coupon)}>
                      {tr('coupons.delete')}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const formOf = (coupon: Coupon | undefined, digits: number): CouponForm =>
  coupon === undefined
    ? { code: '', kind: 'percent', percent: '', amount: '', maxUses: '', expires: '' }
    : {
        code: coupon.code,
        kind: coupon.kind === 'fixed' ? 'fixed' : 'percent',
        percent: percentText(coupon.percent ?? ''),
        amount: coupon.amountMinor === null ? '' : minorToMajor(coupon.amountMinor, digits),
        maxUses: coupon.maxUses === null ? '' : String(coupon.maxUses),
        expires: coupon.expiresAt === null ? '' : coupon.expiresAt.slice(0, 10),
      };

function CouponEditor({ coupon, onSaved }: { readonly coupon: Coupon | undefined; readonly onSaved: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const [form, setForm] = useState<CouponForm>(() => formOf(coupon, digitsOf(store.currency)));
  const [errors, setErrors] = useState<Readonly<Partial<Record<'code' | 'value' | 'maxUses' | 'expires', MessageKey>>>>({});
  const action = useAction();
  const change = (patch: Partial<CouponForm>): void => {
    setForm((was) => ({ ...was, ...patch }));
    setErrors({});
  };

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = couponBody(form, store.currency);
    if (!made.ok) {
      setErrors(made.errors);
      return;
    }
    const saved = await action.run(() => (coupon === undefined ? api.coupons.create(store.id, made.body) : api.coupons.update(store.id, coupon.id, made.body)));
    if (saved === undefined) return;
    notify(tr(coupon === undefined ? 'coupons.created' : 'coupons.saved'));
    if (coupon === undefined) setForm(formOf(undefined, digitsOf(store.currency)));
    onSaved();
  }

  const say = (key: MessageKey | undefined): string | undefined => (key === undefined ? undefined : tr(key));
  return (
    <form className="card" aria-label={tr(coupon === undefined ? 'coupons.new' : 'coupons.edit')} onSubmit={(event) => void submit(event)} noValidate>
      <h3>{tr(coupon === undefined ? 'coupons.new' : 'coupons.edit')}</h3>
      <div className="field-pair">
        <TextField label={tr('coupons.code')} value={form.code} onChange={(code) => change({ code })} dir="ltr" error={say(errors.code)} required />
        <SelectField label={tr('coupons.kind')} value={form.kind} onChange={(kind) => change({ kind: kind === 'fixed' ? 'fixed' : 'percent' })}>
          <option value="percent">{named(lang, 'coupons.kind.', 'percent')}</option>
          <option value="fixed">{named(lang, 'coupons.kind.', 'fixed')}</option>
        </SelectField>
      </div>
      {form.kind === 'percent' ? (
        <TextField label={tr('coupons.percent')} value={form.percent} onChange={(percent) => change({ percent })} dir="ltr" inputMode="decimal" error={say(errors.value)} required />
      ) : (
        <TextField label={tr('coupons.amount')} value={form.amount} onChange={(amount) => change({ amount })} dir="ltr" inputMode="decimal" hint={tr('money.hint', { currency: store.currency })} error={say(errors.value)} required />
      )}
      <div className="field-pair">
        <TextField label={tr('coupons.maxUses')} value={form.maxUses} onChange={(maxUses) => change({ maxUses })} dir="ltr" inputMode="numeric" hint={tr('coupons.maxUses.hint')} error={say(errors.maxUses)} />
        {/* Written, not picked: a day picker is drawn in the browser's language, which may not be the panel's. */}
        <TextField label={tr('coupons.expires')} value={form.expires} onChange={(expires) => change({ expires })} dir="ltr" inputMode="numeric" placeholder={tr('coupons.expires.placeholder')} maxLength={10} hint={tr('coupons.expires.hint')} error={say(errors.expires)} />
      </div>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr(coupon === undefined ? 'coupons.create' : 'coupons.save')}
      </button>
    </form>
  );
}
