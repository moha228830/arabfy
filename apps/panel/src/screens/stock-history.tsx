// The stock history of one variant (spec 18.5, CAT-24): every move of its count with the reason, the change, the count after,
// who made it and the order it belongs to, newest first, a page at a time. Reading it takes the inventory scope.
import { useState, type ReactElement } from 'react';
import type { MovementPage, StockMovement } from '../api/catalog-schemas.ts';
import type { Product } from '../api/schemas.ts';
import { named, pick } from '../lib/i18n.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function StockHistoryScreen({ productId, variantId }: { readonly productId: string; readonly variantId: string }): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const product = useLoad<Product>(() => api.products.get(store.id, productId), `${store.id}|${productId}`);
  const first = useLoad<MovementPage>(() => api.stockHistory.list(store.id, variantId), `${store.id}|${variantId}`);
  const loaded = product.load.state === 'ready' ? product.load.data : undefined;
  const variant = loaded?.variants.find((v) => v.id === variantId);
  const name = loaded === undefined || variant === undefined ? '' : `${pick(lang, loaded.titleAr, loaded.titleEn)} ${pick(lang, variant.titleAr, variant.titleEn)}`.trim();
  return (
    <>
      <PageHead title={tr('history.title', { name })}>
        <a className="btn" href={hashOf({ screen: 'product', storeId: store.id, productId })}>
          {tr('history.back')}
        </a>
      </PageHead>
      <p className="hint">{tr('history.hint')}</p>
      <Loaded loader={first}>{(page) => <Movements variantId={variantId} first={page} />}</Loaded>
    </>
  );
}

function Movements({ variantId, first }: { readonly variantId: string; readonly first: MovementPage }): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const [items, setItems] = useState<readonly StockMovement[]>(first.items);
  const [next, setNext] = useState<string | null>(first.next);
  const more = useAction();
  const when = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  if (items.length === 0) return <Empty hint={tr('history.empty')} />;

  async function loadMore(): Promise<void> {
    if (next === null) return;
    const page = await more.run(() => api.stockHistory.list(store.id, variantId, { after: next }));
    if (page === undefined) return;
    setItems((was) => [...was, ...page.items]);
    setNext(page.next);
  }

  return (
    <>
      <div className="table-wrap">
        <table aria-label={tr('history.table')}>
          <thead>
            <tr>
              <th scope="col">{tr('history.col.at')}</th>
              <th scope="col">{tr('history.col.reason')}</th>
              <th scope="col">{tr('history.col.delta')}</th>
              <th scope="col">{tr('history.col.after')}</th>
              <th scope="col">{tr('history.col.who')}</th>
              <th scope="col">{tr('history.col.order')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((m) => (
              <tr key={m.id}>
                <td>{when.format(new Date(m.at))}</td>
                <td data-reason={m.reason}>{named(lang, 'history.reason.', m.reason)}</td>
                <td dir="ltr">{m.delta > 0 ? `+${String(m.delta)}` : String(m.delta)}</td>
                <td dir="ltr">{m.availableAfter}</td>
                <td>{named(lang, 'history.actor.', m.actorKind)}</td>
                <td dir="ltr">{m.orderNumber === null ? '—' : <a href={hashOf({ screen: 'order', storeId: store.id, orderId: m.orderId ?? '' })}>{`#${String(m.orderNumber)}`}</a>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ErrorNotice error={more.error} />
      {next === null ? null : (
        <div className="row">
          <button type="button" className="bordered" disabled={more.busy} onClick={() => void loadMore()}>
            {tr('history.more')}
          </button>
        </div>
      )}
    </>
  );
}
