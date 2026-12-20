// The frame around every screen: the top bar (brand, account, language, the way back to the page) and, once a
// store is chosen, the list of its areas. The look is the page's: the brand mark, the sidebar rows, the pills.
import type { ReactElement, ReactNode } from 'react';
import type { StoreSummary } from '../api/schemas.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { hashOf, type Route } from '../lib/router.ts';
import { usePanel } from './context.tsx';
import { EntryBanner } from './entry-banner.tsx';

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
  { label: 'nav.home', route: (storeId) => ({ screen: 'home', storeId }), screens: ['home'] },
  { label: 'nav.products', route: (storeId) => ({ screen: 'products', storeId }), screens: ['products', 'product', 'product-new'] },
  { label: 'nav.collections', route: (storeId) => ({ screen: 'collections', storeId }), screens: ['collections'] },
  { label: 'nav.content', route: (storeId) => ({ screen: 'content', storeId }), screens: ['content', 'type-new', 'type-edit', 'entries', 'entry-new', 'entry'] },
  { label: 'nav.submissions', route: (storeId) => ({ screen: 'submissions', storeId }), screens: ['submissions'] },
  { label: 'nav.media', route: (storeId) => ({ screen: 'media', storeId }), screens: ['media'] },
  { label: 'nav.orders', route: (storeId) => ({ screen: 'orders', storeId }), screens: ['orders', 'to-collect', 'order', 'order-sheet'] },
  { label: 'nav.notifications', route: (storeId) => ({ screen: 'notifications', storeId }), screens: ['notifications'], badge: true },
  { label: 'nav.settings', route: (storeId) => ({ screen: 'sales-settings', storeId }), screens: ['sales-settings'] },
  { label: 'nav.policies', route: (storeId) => ({ screen: 'policies', storeId }), screens: ['policies'] },
  { label: 'nav.plan', route: (storeId) => ({ screen: 'plan', storeId }), screens: ['plan'] },
  { label: 'nav.access', route: (storeId) => ({ screen: 'admin-access', storeId }), screens: ['admin-access'] },
  { label: 'nav.staff', route: (storeId) => ({ screen: 'soon', storeId, area: 'staff' }), screens: [], soon: true },
];

function isHere(item: NavItem, route: Route, target: Route): boolean {
  if (item.soon === true) return route.screen === 'soon' && target.screen === 'soon' && route.area === target.area;
  return item.screens.includes(route.screen);
}

export function Shell({ route, store, email, toast, unread, children }: { readonly unread?: number | undefined; readonly route: Route; readonly store: StoreSummary | undefined; readonly email: string | undefined; readonly toast: ReactNode; readonly children: ReactNode }): ReactElement {
  const { lang, setLang, tr } = usePanel();
  const other = lang === 'ar' ? 'en' : 'ar';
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
        {email === undefined ? null : <span className="account">{tr('top.account', { email })}</span>}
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
            {NAV.map((item) => {
              const target = item.route(store.id);
              return (
                <a key={item.label} href={hashOf(target)} {...(isHere(item, route, target) ? { 'aria-current': 'page' as const } : {})}>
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
        <main id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
      {toast}
    </>
  );
}
