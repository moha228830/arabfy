// The frame around every screen: the top bar (brand, account, language, the way back to the page) and, once a
// store is chosen, the list of its areas. The look is the page's: the brand mark, the sidebar rows, the pills.
import type { ReactElement, ReactNode } from 'react';
import type { StoreSummary } from '../api/schemas.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { hashOf, type Route } from '../lib/router.ts';
import { canOpen } from '../lib/access.ts';
import { usePanel } from './context.tsx';
import { EntryBanner } from './entry-banner.tsx';
import { StoreLinks } from './store-links.tsx';
import { MobileNav, type NavEntry } from './mobile-nav.tsx';

const LANGUAGE_NAMES = { ar: 'العربية', en: 'English' } as const;

interface NavItem {
  readonly label: MessageKey;
  readonly route: (storeId: string) => Route;
  /** The route screens that count as being inside this area. */
  readonly screens: readonly Route['screen'][];
  readonly soon?: boolean;
  /** Draws the unread count beside the label. */
  readonly badge?: boolean;
}

const NAV: readonly NavItem[] = [
  { label: 'nav.home', route: (storeId) => ({ screen: 'home', storeId }), screens: ['home', 'low-stock'] },
  { label: 'nav.products', route: (storeId) => ({ screen: 'products', storeId }), screens: ['products', 'product', 'product-new', 'stock-history'] },
  { label: 'nav.collections', route: (storeId) => ({ screen: 'collections', storeId }), screens: ['collections'] },
  { label: 'nav.content', route: (storeId) => ({ screen: 'content', storeId }), screens: ['content', 'type-new', 'type-edit', 'entries', 'entry-new', 'entry'] },
  { label: 'nav.submissions', route: (storeId) => ({ screen: 'submissions', storeId }), screens: ['submissions'] },
  { label: 'nav.media', route: (storeId) => ({ screen: 'media', storeId }), screens: ['media'] },
  { label: 'nav.orders', route: (storeId) => ({ screen: 'orders', storeId }), screens: ['orders', 'to-collect', 'order', 'order-sheet'] },
  { label: 'nav.customers', route: (storeId) => ({ screen: 'customers', storeId }), screens: ['customers', 'customer'] },
  { label: 'nav.abandoned', route: (storeId) => ({ screen: 'abandoned', storeId }), screens: ['abandoned'] },
  { label: 'nav.reviews', route: (storeId) => ({ screen: 'reviews', storeId }), screens: ['reviews'] },
  { label: 'nav.campaigns', route: (storeId) => ({ screen: 'campaigns', storeId }), screens: ['campaigns'] },
  { label: 'nav.offers', route: (storeId) => ({ screen: 'offers', storeId }), screens: ['offers'] },
  { label: 'nav.traffic', route: (storeId) => ({ screen: 'traffic', storeId }), screens: ['traffic'] },
  { label: 'nav.gift_cards', route: (storeId) => ({ screen: 'gift-cards', storeId }), screens: ['gift-cards'] },
  { label: 'nav.loyalty', route: (storeId) => ({ screen: 'loyalty', storeId }), screens: ['loyalty'] },
  { label: 'nav.affiliates', route: (storeId) => ({ screen: 'affiliates', storeId }), screens: ['affiliates'] },
  { label: 'nav.notifications', route: (storeId) => ({ screen: 'notifications', storeId }), screens: ['notifications'], badge: true },
  { label: 'nav.reports', route: (storeId) => ({ screen: 'reports', storeId }), screens: ['reports', 'report'] },
  { label: 'nav.customize', route: (storeId) => ({ screen: 'customize', storeId }), screens: ['customize'] },
  { label: 'nav.general', route: (storeId) => ({ screen: 'store-settings', storeId }), screens: ['store-settings'] },
  { label: 'nav.discounts', route: (storeId) => ({ screen: 'discounts', storeId }), screens: ['discounts'] },
  { label: 'nav.shipping', route: (storeId) => ({ screen: 'shipping', storeId }), screens: ['shipping'] },
  { label: 'nav.payment', route: (storeId) => ({ screen: 'payment', storeId }), screens: ['payment'] },
  { label: 'nav.tax', route: (storeId) => ({ screen: 'tax', storeId }), screens: ['tax'] },
  { label: 'nav.tracking', route: (storeId) => ({ screen: 'tracking', storeId }), screens: ['tracking'] },
  { label: 'nav.apps', route: (storeId) => ({ screen: 'apps', storeId }), screens: ['apps'] },
  { label: 'nav.settings', route: (storeId) => ({ screen: 'sales-settings', storeId }), screens: ['sales-settings'] },
  { label: 'nav.policies', route: (storeId) => ({ screen: 'policies', storeId }), screens: ['policies'] },
  { label: 'nav.plan', route: (storeId) => ({ screen: 'plan', storeId }), screens: ['plan'] },
  { label: 'nav.access', route: (storeId) => ({ screen: 'admin-access', storeId }), screens: ['admin-access'] },
  { label: 'nav.staff', route: (storeId) => ({ screen: 'staff', storeId }), screens: ['staff'] },
  { label: 'nav.developers', route: (storeId) => ({ screen: 'developers', storeId }), screens: ['developers'] },
  { label: 'nav.activity', route: (storeId) => ({ screen: 'activity', storeId }), screens: ['activity'] },
];

function isHere(item: NavItem, route: Route): boolean {
  return item.screens.includes(route.screen);
}

/** The four sections the bar of a phone keeps in reach; everything else is in its menu. */
const BAR: readonly NavItem['label'][] = ['nav.home', 'nav.orders', 'nav.products', 'nav.notifications'];

export function Shell({ route, store, email, toast, unread, children }: { readonly unread?: number | undefined; readonly route: Route; readonly store: StoreSummary | undefined; readonly email: string | undefined; readonly toast: ReactNode; readonly children: ReactNode }): ReactElement {
  const { lang, setLang, tr } = usePanel();
  const other = lang === 'ar' ? 'en' : 'ar';
  // Only the areas this account can open (spec 3): the sidebar, the phone bar and its menu all draw from this one list.
  const reachable = store === undefined ? [] : NAV.filter((item) => canOpen(store, item.screens[0] ?? 'home'));
  const entries: readonly (NavEntry & { readonly name: NavItem['label'] })[] =
    store === undefined
      ? []
      : reachable.map((item) => {
          const target = item.route(store.id);
          return { name: item.label, key: item.label, label: tr(item.label), href: hashOf(target), current: isHere(item, route), count: item.badge === true ? unread : undefined, soon: item.soon === true ? tr('nav.soon') : undefined };
        });
  return (
    <>
      <a className="skip" href="#main">
        {tr('app.skip')}
      </a>
      <EntryBanner />
      <header className="topbar">
        <a className="brand" href={hashOf({ screen: 'stores' })}>
          <span className="brand-mark" aria-hidden="true">
            س
          </span>
          <span>{tr('brand.name')}</span>
          <small>{tr('brand.panel')}</small>
        </a>
        <div className="spacer" />
        {store === undefined ? null : <StoreLinks store={store} />}
        {email === undefined ? null : <span className="account">{tr('top.account', { email })}</span>}
        {email === undefined ? null : (
          <a className="btn bordered" href={hashOf({ screen: 'security' })} {...(route.screen === 'security' ? { 'aria-current': 'page' as const } : {})}>
            {tr('mfa.nav')}
          </a>
        )}
        <button type="button" className="bordered" aria-label={tr('top.language')} lang={other} data-language-name onClick={() => setLang(other)}>
          {LANGUAGE_NAMES[other]}
        </button>
        <a className="btn bordered" href="/">
          {tr('top.back')}
        </a>
      </header>
      <div className={store === undefined ? 'shell no-nav' : 'shell'}>
        {store === undefined ? null : (
          <nav className="nav" aria-label={tr('nav.label')}>
            <div className="store-name">{store.name}</div>
            {reachable.map((item) => {
              const target = item.route(store.id);
              return (
                <a key={item.label} href={hashOf(target)} {...(isHere(item, route) ? { 'aria-current': 'page' as const } : {})}>
                  {tr(item.label)}
                  {item.badge === true && unread !== undefined && unread > 0 ? (
                    <span className="count" aria-label={tr('notices.unread', { count: unread })}>
                      {unread}
                    </span>
                  ) : null}
                  {item.soon === true ? <span className="soon">{tr('nav.soon')}</span> : null}
                </a>
              );
            })}
          </nav>
        )}
        {store === undefined ? null : <MobileNav storeName={store.name} bar={BAR.flatMap((name) => entries.filter((entry) => entry.name === name))} all={entries} />}
        <main id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
      {toast}
    </>
  );
}
