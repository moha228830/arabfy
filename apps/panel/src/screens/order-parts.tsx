// The small pieces the order screens share: the pill of a status in each of the three machines, the lines of an order
// and its totals as the server wrote them. Nothing here adds a number: the totals are the server's.
import type { ReactElement } from 'react';
import type { OrderBase } from '../api/sales-schemas.ts';
import { named, pick, type Lang } from '../lib/i18n.ts';
import { formatMinor } from '../lib/money.ts';
import { toneOf } from '../lib/orders.ts';
import { usePanel } from '../ui/context.tsx';

const PREFIX = { order: 'ostatus.', fulfilment: 'fstatus.', payment: 'pstatus.' } as const;

/** The word of a status of one of the machines, in the language of the panel. */
export const statusWord = (lang: Lang, machine: keyof typeof PREFIX, status: string): string => named(lang, PREFIX[machine], status);

export function Pill({ machine, status }: { readonly machine: keyof typeof PREFIX; readonly status: string }): ReactElement {
  const { lang } = usePanel();
  const tone = toneOf(status);
  return <span className={tone === '' ? 'pill' : `pill ${tone}`}>{statusWord(lang, machine, status)}</span>;
}

/** The order's status, its delivery's and its payment's, side by side. */
export function Pills({ status, fulfilment, payment }: { readonly status: string; readonly fulfilment: string; readonly payment: string }): ReactElement {
  return (
    <span className="pills">
      <Pill machine="order" status={status} />
      <Pill machine="fulfilment" status={fulfilment} />
      <Pill machine="payment" status={payment} />
    </span>
  );
}

export function LinesTable({ order }: { readonly order: OrderBase }): ReactElement {
  const { lang, tr } = usePanel();
  return (
    <div className="table-wrap">
      <table aria-label={tr('order.lines')}>
        <thead>
          <tr>
            <th scope="col">{tr('order.col.item')}</th>
            <th scope="col">{tr('order.col.sku')}</th>
            <th scope="col">{tr('order.col.qty')}</th>
            <th scope="col">{tr('order.col.unit')}</th>
            <th scope="col">{tr('order.col.line')}</th>
          </tr>
        </thead>
        <tbody>
          {order.lines.map((line) => (
            <tr key={line.id}>
              <td>
                <div>{pick(lang, line.titleAr, line.titleEn)}</div>
                <div className="hint">{pick(lang, line.variantTitleAr, line.variantTitleEn)}</div>
                {line.addons.map((a, i) => (
                  <div className="hint" key={`${String(i)}-${a.nameEn}`} data-addon>
                    {`${pick(lang, a.groupNameAr, a.groupNameEn)}: ${pick(lang, a.nameAr, a.nameEn)}`}
                    {a.deltaMinor === '0' ? '' : ` (+${formatMinor(a.deltaMinor, order.currency, lang)})`}
                  </div>
                ))}
                {line.note === '' ? null : (
                  <div className="hint" data-note>
                    {`${tr('orderline.note')}: ${line.note}`}
                  </div>
                )}
              </td>
              <td dir="ltr">{line.sku ?? '—'}</td>
              <td>{line.unitAr === '' && line.unitEn === '' ? line.quantity : `${String(line.quantity)} ${pick(lang, line.unitAr, line.unitEn)}`}</td>
              <td dir="ltr">{formatMinor(line.unitPriceMinor, order.currency, lang)}</td>
              <td dir="ltr">{formatMinor(line.lineTotalMinor, order.currency, lang)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const isZero = (minor: string): boolean => /^0+$/u.test(minor);

export function Totals({ order }: { readonly order: OrderBase }): ReactElement {
  const { tr, lang } = usePanel();
  const rows: readonly (readonly [string, string, boolean])[] = [
    [tr('order.subtotal'), order.subtotalMinor, true],
    [tr('order.discount'), order.discountMinor, !isZero(order.discountMinor)],
    [tr('order.delivery'), order.deliveryMinor, true],
    [tr('order.codfee'), order.codFeeMinor, !isZero(order.codFeeMinor)],
  ];
  return (
    <dl className="totals">
      {rows.map(([label, minor, shown]) =>
        shown ? (
          <div key={label}>
            <dt>{label}</dt>
            <dd dir="ltr">{formatMinor(minor, order.currency, lang)}</dd>
          </div>
        ) : null,
      )}
      {order.tax === undefined || order.tax.inclusive ? null : (
        <div>
          <dt>{tr('order.tax.added', { rate: order.tax.rate })}</dt>
          <dd dir="ltr">{formatMinor(order.tax.taxMinor, order.currency, lang)}</dd>
        </div>
      )}
      <div className="grand">
        <dt>{tr('order.total')}</dt>
        <dd dir="ltr">{formatMinor(order.totalMinor, order.currency, lang)}</dd>
      </div>
      {order.tax === undefined || !order.tax.inclusive ? null : (
        <div>
          <dt>{tr('order.tax.included', { rate: order.tax.rate })}</dt>
          <dd dir="ltr">{formatMinor(order.tax.taxMinor, order.currency, lang)}</dd>
        </div>
      )}
    </dl>
  );
}

/** A label and its value, for the customer and the address. */
export function Fact({ label, children, ltr }: { readonly label: string; readonly children: string; readonly ltr?: boolean }): ReactElement | null {
  if (children === '') return null;
  return (
    <div>
      <dt>{label}</dt>
      <dd {...(ltr === true ? { dir: 'ltr' as const } : {})}>{children}</dd>
    </div>
  );
}

/** The payment method as it was named the day the order was placed; an order from before that has no name kept, so today's word stands. */
export function methodName(order: OrderBase, lang: Lang): string {
  return pick(lang, order.paymentMethodName.ar, order.paymentMethodName.en) || named(lang, 'omethod.', order.paymentMethod);
}

/** The delivery zone with the fee it had the day the order was placed; empty for an order that kept none. */
export function zoneText(order: OrderBase, lang: Lang): string {
  const name = pick(lang, order.zoneName.ar, order.zoneName.en);
  if (name === '') return '';
  return order.zoneFeeMinor === null ? name : `${name} · ${formatMinor(order.zoneFeeMinor, order.currency, lang)}`;
}

/** How the return of an order ended: before or after delivery, the stock, and what was paid back. */
export function ReturnOutcomeNote({ order }: { readonly order: OrderBase }): ReactElement | null {
  const { tr, lang } = usePanel();
  const outcome = order.returnOutcome;
  if (outcome === null) return null;
  return (
    <p className="notice" aria-label={tr('order.return')}>
      <strong>{tr(outcome.kind === 'undelivered' ? 'order.return.undelivered' : 'order.return.after_delivery')}</strong>
      {` · ${tr(outcome.restocked ? 'order.return.stock.yes' : 'order.return.stock.no')}`}
      {outcome.refundMinor === '0' ? '' : ` · ${tr('order.return.refund', { amount: formatMinor(outcome.refundMinor, order.currency, lang) })}`}
      {outcome.reason === '' ? '' : ` · ${outcome.reason}`}
    </p>
  );
}

/** How the order reaches the shopper, as it was when it was placed: the method, or the place to collect it from, and the window. */
export function deliveryText(order: OrderBase, lang: Lang): string {
  const d = order.delivery;
  const where = d.mode === 'pickup' && d.pickup !== null ? `${pick(lang, d.pickup.name.ar, d.pickup.name.en)}${d.pickup.address === '' ? '' : ` (${d.pickup.address})`}` : pick(lang, d.method.ar, d.method.en);
  const when = d.slot === null ? '' : `${d.slot.date} ${d.slot.starts}-${d.slot.ends}`;
  return [where, when].filter((p) => p !== '').join(' · ');
}
