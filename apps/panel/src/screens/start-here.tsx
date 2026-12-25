// The «start here» list of the home (UI-15): the four things a store needs before it takes an order, each opening the
// screen where it is done. Only the steps this account can open are listed; the list is gone once all four are done.
import type { ReactElement } from 'react';
import type { Overview } from '../api/home-schemas.ts';
import type { StoreSummary } from '../api/schemas.ts';
import { canOpen } from '../lib/access.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { hashOf, type Route } from '../lib/router.ts';
import { usePanel } from '../ui/context.tsx';

type Setup = Overview['setup'];
type Step = readonly [keyof Setup, MessageKey, Route];

export function StartHere({ store, setup }: { readonly store: StoreSummary; readonly setup: Setup }): ReactElement | null {
  const { tr } = usePanel();
  if (Object.values(setup).every(Boolean)) return null;
  const steps: readonly Step[] = [
    ['product', 'start.product', { screen: 'product-new', storeId: store.id }],
    ['zone', 'start.zone', { screen: 'shipping', storeId: store.id }],
    ['payment', 'start.payment', { screen: 'payment', storeId: store.id }],
    ['published', 'start.published', { screen: 'store-settings', storeId: store.id }],
  ];
  return (
    <section className="card start-here" aria-labelledby="start-here-title">
      <h2 id="start-here-title">{tr('start.title')}</h2>
      <p className="hint">{tr('start.hint')}</p>
      <ol className="start-list">
        {steps
          .filter(([, , route]) => canOpen(store, route.screen))
          .map(([key, label, route]) => (
            <li key={key} data-done={setup[key] ? 'true' : 'false'}>
              <a href={hashOf(route)}>{tr(label)}</a>
              {setup[key] ? <span className="pill">{tr('start.done')}</span> : null}
            </li>
          ))}
      </ol>
    </section>
  );
}
