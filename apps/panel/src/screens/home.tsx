// The overview of one store (spec 13.4): four cards with the numbers a merchant opens the panel for (orders waiting,
// orders late for confirmation, the cash collected today and this week, products running low), each opening the list
// it counts, and below them the doors to every area. The numbers come from one read; a staff member who may not read
// orders gets the doors alone.
import type { ReactElement } from 'react';
import { ApiError } from '../api/http.ts';
import type { Overview } from '../api/home-schemas.ts';
import type { StoreSummary } from '../api/schemas.ts';
import { canOpen } from '../lib/access.ts';
import { named, type MessageKey } from '../lib/i18n.ts';
import { formatMinor } from '../lib/money.ts';
import { hashOf, type Route } from '../lib/router.ts';
import { usePanel } from '../ui/context.tsx';
import { Loaded, PageHead, StatusPill } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';

interface Card {
  readonly id: string;
  readonly title: MessageKey;
  readonly value: string;
  readonly hint: string;
  readonly route: Route;
  /** Draws the card as something to do now: there is work waiting. */
  readonly urgent: boolean;
  readonly money?: boolean;
}

function cardsOf(overview: Overview, storeId: string, tr: ReturnType<typeof usePanel>['tr'], lang: 'ar' | 'en'): readonly Card[] {
  const money = (minor: string): string => formatMinor(minor, overview.currency, lang);
  const salesHint = (orders: number): string => tr('home.card.sales.hint', { count: orders });
  return [
    { id: 'pending', title: 'home.card.pending', value: String(overview.awaiting.count), hint: tr('home.card.pending.hint'), route: { screen: 'orders', storeId, preset: 'pending' }, urgent: overview.awaiting.count > 0 },
    { id: 'late', title: 'home.card.late', value: String(overview.awaiting.late), hint: tr('home.card.late.hint', { hours: overview.lateAfterHours }), route: { screen: 'orders', storeId, preset: 'late' }, urgent: overview.awaiting.late > 0 },
    { id: 'today', title: 'home.card.today', value: money(overview.sales.today.minor), hint: salesHint(overview.sales.today.orders), route: { screen: 'orders', storeId, preset: 'collected' }, urgent: false, money: true },
    { id: 'week', title: 'home.card.week', value: money(overview.sales.week.minor), hint: salesHint(overview.sales.week.orders), route: { screen: 'orders', storeId, preset: 'collected' }, urgent: false, money: true },
    { id: 'low', title: 'home.card.low', value: String(overview.lowStock.count), hint: tr('home.card.low.hint'), route: { screen: 'low-stock', storeId }, urgent: overview.lowStock.count > 0 },
  ];
}

function Cards({ store }: { readonly store: StoreSummary }): ReactElement | null {
  const { api, lang, tr } = usePanel();
  const overview = useLoad(() => api.overview.get(store.id), `overview:${store.id}`);
  // The numbers are for whoever reads orders: for anyone else the panel simply has no cards, and says nothing about it.
  if (overview.load.state === 'error' && overview.load.error instanceof ApiError && overview.load.error.status === 403) return null;
  return (
    <section aria-label={tr('home.cards')} className="home-cards">
      <Loaded loader={overview}>
        {(data) => (
          <div className="stats">
            {cardsOf(data, store.id, tr, lang).map((card) => (
              <a key={card.id} className={card.urgent ? 'stat urgent' : 'stat'} href={hashOf(card.route)} data-card={card.id} aria-label={`${tr(card.title)}: ${card.value}. ${tr('home.card.open')}`}>
                <span className="stat-title">{tr(card.title)}</span>
                <span className="stat-value" {...(card.money === true ? { dir: 'ltr' } : {})}>
                  {card.value}
                </span>
                <span className="hint">{card.hint}</span>
              </a>
            ))}
          </div>
        )}
      </Loaded>
    </section>
  );
}

type Door = readonly [Route, MessageKey, MessageKey];

export function HomeScreen({ store }: { readonly store: StoreSummary }): ReactElement {
  const { tr, lang } = usePanel();
  const doors: readonly Door[] = [
    [{ screen: 'products', storeId: store.id }, 'nav.products', 'home.products.desc'],
    [{ screen: 'collections', storeId: store.id }, 'nav.collections', 'home.collections.desc'],
    [{ screen: 'content', storeId: store.id }, 'nav.content', 'home.content.desc'],
    [{ screen: 'submissions', storeId: store.id }, 'nav.submissions', 'home.submissions.desc'],
    [{ screen: 'media', storeId: store.id }, 'nav.media', 'home.media.desc'],
    [{ screen: 'orders', storeId: store.id }, 'nav.orders', 'home.orders.desc'],
    [{ screen: 'store-settings', storeId: store.id }, 'nav.general', 'home.general.desc'],
    [{ screen: 'sales-settings', storeId: store.id }, 'nav.settings', 'home.settings.desc'],
  ];
  return (
    <>
      <PageHead title={store.name}>
        <StatusPill status={store.status} of="store" />
      </PageHead>
      <p className="hint">{tr('home.status', { status: named(lang, 'store.status.', store.status) })}</p>
      {canOpen(store, 'orders') ? <Cards store={store} /> : null}
      <h2 className="section-title">{tr('home.sections')}</h2>
      <div className="grid">
        {doors.filter(([route]) => canOpen(store, route.screen)).map(([route, title, description]) => (
          <a key={title} className="tile" href={hashOf(route)}>
            <h2>{tr(title)}</h2>
            <p>{tr(description)}</p>
          </a>
        ))}
      </div>
    </>
  );
}
