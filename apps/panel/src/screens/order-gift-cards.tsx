// What gift cards did on an order: what they paid of it, and the cards it bought (spec 18.14).
import type { ReactElement } from 'react';
import { formatMinor } from '../lib/money.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { useLoad } from '../ui/use-load.ts';

export function OrderGiftCardsCard({ orderId, currency, version }: { readonly orderId: string; readonly currency: string; readonly version: string }): ReactElement | null {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.giftCards.ofOrder(store.id, orderId), `gift|${store.id}|${orderId}|${version}`);
  if (loader.load.state !== 'ready') return null;
  const { paid, bought } = loader.load.data;
  if (paid.length === 0 && bought.length === 0) return null;
  const money = (minor: string): string => formatMinor(minor, currency, lang);
  return (
    <section className="card" aria-label={tr('gc.order.title')}>
      <h2>{tr('gc.order.title')}</h2>
      <ul className="plain">
        {paid.map((p) => (
          <li key={p.cardId}>
            {tr('gc.order.paid', { digits: p.last4, amount: money(p.amountMinor) })}
            {p.returnedMinor === '0' ? '' : ` · ${tr('gc.order.returned', { amount: money(p.returnedMinor) })}`}
          </li>
        ))}
        {bought.map((c) => (
          <li key={c.cardId}>
            {tr('gc.order.bought', { digits: c.last4, amount: money(c.balanceMinor) })} · {tr(c.status === 'active' ? 'gc.status.active' : 'gc.status.disabled')}
          </li>
        ))}
      </ul>
    </section>
  );
}
