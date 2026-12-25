// The discounts (spec 10.1, 10.2, 18.6): a code that takes a percent or a fixed amount off, free shipping, buy X get Y,
// and the automatic ones with no code, with a limit on uses and an end day. The same form makes one and changes one.
// A discount that orders have used cannot be deleted (the server says so in its own words); giving it an end day, or
// switching it off, is the way to stop it.
import { useState, type ReactElement } from 'react';
import type { Coupon } from '../api/sales-schemas.ts';
import type { Lang, MessageKey } from '../lib/i18n.ts';
import { formatMinor } from '../lib/money.ts';
import { cursorPages } from '../lib/paging.ts';
import { percentText } from '../lib/sales-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { DiscountEditor } from './discount-editor.tsx';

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
            {list.items.map((coupon) => (coupon.id === chosen ? <DiscountEditor key={coupon.id} coupon={coupon} onSaved={() => { setChosen(undefined); coupons.reload(); }} /> : null))}
          </>
        )}
      </Loaded>
      <DiscountEditor coupon={undefined} onSaved={coupons.reload} />
    </section>
  );
}

function valueOf(coupon: Coupon, currency: string, lang: Lang, say: (key: MessageKey, gaps: Record<string, string>) => string): string {
  if (coupon.kind === 'percent') return say('coupons.value.percent', { value: percentText(coupon.percent ?? '') });
  if (coupon.kind === 'free_shipping') return say('discounts.value.free_shipping', {});
  if (coupon.kind === 'buy_x_get_y') {
    const percent = percentText(coupon.getPercent ?? '100');
    const gaps = { buy: String(coupon.buyQuantity ?? ''), get: String(coupon.getQuantity ?? ''), percent };
    return percent === '100' ? say('discounts.value.buy_x_get_y', gaps) : say('discounts.value.buy_x_get_y.part', gaps);
  }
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
              <th scope="col">{tr('discounts.col.state')}</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {coupons.map((coupon) => (
              <tr key={coupon.id}>
                <td dir="ltr">{coupon.code ?? coupon.title}</td>
                <td>{valueOf(coupon, store.currency, lang, tr)}</td>
                <td>{coupon.maxUses === null ? tr('coupons.used.open', { used: coupon.usedCount }) : tr('coupons.used', { used: coupon.usedCount, max: coupon.maxUses })}</td>
                <td dir="ltr">{coupon.expiresAt === null ? tr('coupons.never') : coupon.expiresAt.slice(0, 10)}</td>
                <td>{[coupon.active ? tr('discounts.state.active') : tr('discounts.state.off'), coupon.automatic ? tr('discounts.state.automatic') : '', coupon.combinable ? tr('discounts.state.combinable') : ''].filter((word) => word !== '').join(' · ')}</td>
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
