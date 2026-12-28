// The panel: reads the address, the session and the language the page left in this browser, loads the
// merchant's stores and draws the screen the address names. It signs nobody in: with no token it says
// to sign in on the page (spec 8, 13.4).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { createApi } from './api/api.ts';
import { createDownload } from './api/download.ts';
import { createHttp } from './api/http.ts';
import { canOpen } from './lib/access.ts';
import { assertNever } from './lib/never.ts';
import type { StoreSummary } from './api/schemas.ts';
import { t, type Lang } from './lib/i18n.ts';
import { readEntryToken, readLanguage, readToken, writeLanguage, applyDocumentLanguage } from './lib/session.ts';
import { go, useRoute } from './lib/use-route.ts';
import type { Route } from './lib/router.ts';
import { NoAccessScreen, NotFoundScreen, SignInScreen, StoresScreen } from './screens/basic.tsx';
import { AdminAccessScreen } from './screens/admin-access.tsx';
import { AbandonedScreen } from './screens/abandoned.tsx';
import { AffiliatesScreen } from './screens/affiliates.tsx';
import { GiftCardsScreen } from './screens/gift-cards.tsx';
import { LoyaltyScreen } from './screens/loyalty.tsx';
import { CustomerScreen } from './screens/customer.tsx';
import { CustomersScreen } from './screens/customers.tsx';
import { CampaignsScreen } from './screens/campaigns.tsx';
import { OffersScreen } from './screens/offers.tsx';
import { ReviewsScreen } from './screens/reviews.tsx';
import { CollectionsScreen } from './screens/collections.tsx';
import { CustomizeScreen } from './screens/customize.tsx';
import { EntriesScreen, EntryScreen } from './screens/entries.tsx';
import { HomeScreen } from './screens/home.tsx';
import { LowStockScreen } from './screens/low-stock.tsx';
import { MediaScreen } from './screens/media.tsx';
import { NotificationsScreen } from './screens/notifications.tsx';
import { PlanUsageScreen } from './screens/plan-usage.tsx';
import { PoliciesScreen } from './screens/policies.tsx';
import { OrderScreen } from './screens/order.tsx';
import { SheetScreen } from './screens/order-sheet.tsx';
import { CollectScreen, OrdersScreen } from './screens/orders.tsx';
import { ProductScreen } from './screens/product.tsx';
import { ProductsScreen } from './screens/products.tsx';
import { ReportScreen } from './screens/report.tsx';
import { ReportsScreen } from './screens/reports.tsx';
import { StockHistoryScreen } from './screens/stock-history.tsx';
import { TaxScreen } from './screens/tax.tsx';
import { TrafficScreen } from './screens/traffic.tsx';
import { TrackingScreen } from './screens/tracking.tsx';
import { SalesSettingsScreen } from './screens/sales-settings.tsx';
import { AppsScreen } from './screens/apps.tsx';
import { DiscountsScreen, PaymentScreen, ShippingScreen } from './screens/sales-screens.tsx';
import { InviteScreen, InviteSignIn } from './screens/invite.tsx';
import { StaffScreen } from './screens/staff.tsx';
import { DevelopersScreen } from './screens/developers.tsx';
import { ActivityScreen } from './screens/activity.tsx';
import { SecurityScreen } from './screens/security.tsx';
import { StoreLocked } from './screens/store-locked.tsx';
import { StoreSettingsScreen } from './screens/store-settings.tsx';
import { SubmissionsScreen } from './screens/submissions.tsx';
import { ContentScreen, TypeScreen } from './screens/types.tsx';
import { PanelContext, StoreContext, type PanelContextValue } from './ui/context.tsx';
import { Loading, LoadFailed, Toast } from './ui/parts.tsx';
import { Shell } from './ui/shell.tsx';
import { useLoad } from './ui/use-load.ts';
import { useUnread } from './ui/use-unread.ts';

const TOAST_MS = 5000;

function screenOf(route: Route, store: StoreSummary): ReactElement {
  switch (route.screen) {
    case 'home':
      return <HomeScreen store={store} />;
    case 'reports':
      return <ReportsScreen />;
    case 'report':
      return <ReportScreen key={route.kind} kind={route.kind} />;
    case 'products':
      return <ProductsScreen />;
    case 'product-new':
      return <ProductScreen productId={undefined} />;
    case 'product':
      return <ProductScreen key={route.productId} productId={route.productId} />;
    case 'stock-history':
      return <StockHistoryScreen key={route.variantId} productId={route.productId} variantId={route.variantId} />;
    case 'collections':
      return <CollectionsScreen />;
    case 'content':
      return <ContentScreen />;
    case 'type-new':
      return <TypeScreen handle={undefined} />;
    case 'type-edit':
      return <TypeScreen key={route.handle} handle={route.handle} />;
    case 'entries':
      return <EntriesScreen key={route.handle} handle={route.handle} />;
    case 'entry-new':
      return <EntryScreen key={route.handle} handle={route.handle} entryId={undefined} />;
    case 'entry':
      return <EntryScreen key={route.entryId} handle={route.handle} entryId={route.entryId} />;
    case 'submissions':
      return <SubmissionsScreen />;
    case 'media':
      return <MediaScreen />;
    case 'orders':
      return <OrdersScreen key={route.preset ?? 'all'} preset={route.preset} />;
    case 'to-collect':
      return <CollectScreen />;
    case 'order':
      return <OrderScreen key={route.orderId} orderId={route.orderId} />;
    case 'order-sheet':
      return <SheetScreen key={route.orderId} orderId={route.orderId} />;
    case 'customers':
      return <CustomersScreen />;
    case 'customer':
      return <CustomerScreen key={route.customerId} customerId={route.customerId} />;
    case 'abandoned':
      return <AbandonedScreen />;
    case 'reviews':
      return <ReviewsScreen />;
    case 'campaigns':
      return <CampaignsScreen />;
    case 'offers':
      return <OffersScreen />;
    case 'discounts':
      return <DiscountsScreen />;
    case 'shipping':
      return <ShippingScreen />;
    case 'payment':
      return <PaymentScreen />;
    case 'apps':
      return <AppsScreen />;
    case 'tax':
      return <TaxScreen />;
    case 'traffic':
      return <TrafficScreen />;
    case 'gift-cards':
      return <GiftCardsScreen />;
    case 'loyalty':
      return <LoyaltyScreen />;
    case 'affiliates':
      return <AffiliatesScreen />;
    case 'tracking':
      return <TrackingScreen />;
    case 'sales-settings':
      return <SalesSettingsScreen />;
    case 'store-settings':
      return <StoreSettingsScreen />;
    case 'low-stock':
      return <LowStockScreen />;
    case 'plan':
      return <PlanUsageScreen />;
    case 'policies':
      return <PoliciesScreen />;
    case 'notifications':
      return <NotificationsScreen />;
    case 'admin-access':
      return <AdminAccessScreen />;
    case 'staff':
      return <StaffScreen />;
    case 'developers':
      return <DevelopersScreen />;
    case 'activity':
      return <ActivityScreen />;
    case 'customize':
      return <CustomizeScreen confirm={route.confirm} />;
    case 'security':
    case 'invite':
    case 'stores':
    case 'notFound':
      return <NotFoundScreen />;
  }
  return assertNever(route);
}

export function App(): ReactElement {
  const route = useRoute();
  const [lang, setLangState] = useState<Lang>(() => readLanguage(globalThis.localStorage));
  const [expired, setExpired] = useState(false);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const langRef = useRef(lang);
  langRef.current = lang;
  const locked = useRef<() => void>(() => undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // `fetch` is called through an arrow: handed over bare, the browser refuses it as called on the wrong object.
  const api = useMemo(() => {
    const deps = {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
      token: () => readEntryToken(globalThis.sessionStorage) ?? readToken(globalThis.localStorage),
      language: () => langRef.current,
    };
    return createApi(createHttp({ ...deps, onUnauthorized: () => setExpired(true), onStoreLocked: () => locked.current() }), createDownload(deps));
  }, []);

  const setLang = useCallback((next: Lang) => {
    writeLanguage(globalThis.localStorage, next);
    setLangState(next);
  }, []);
  const notify = useCallback((text: string) => {
    setMessage(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(undefined), TOAST_MS);
  }, []);

  useEffect(() => {
    applyDocumentLanguage(document, lang);
    document.title = `${t(lang, 'brand.name')} — ${t(lang, 'brand.panel')}`;
  }, [lang]);

  const signedIn = (readEntryToken(globalThis.sessionStorage) ?? readToken(globalThis.localStorage)) !== undefined;
  // The platform team inside a store (UI-9) has no stores of its own: its one store is the one the entry is inside.
  const inEntry = readEntryToken(globalThis.sessionStorage) !== undefined;
  const stores = useLoad<readonly StoreSummary[]>(
    () => {
      if (!signedIn) return Promise.resolve([]);
      if (!inEntry) return api.stores.list();
      return api.account.adminEntry().then((entry) => (entry.active && entry.store !== undefined ? [entry.store] : []));
    },
    `stores:${String(signedIn)}:${String(inEntry)}`,
  );
  const account = useLoad(() => (signedIn ? api.account.me() : Promise.reject(new Error('no session'))), `account:${String(signedIn)}`);
  const email = account.load.state === 'ready' ? account.load.data.email : undefined;

  const storeId = 'storeId' in route ? route.storeId : undefined;
  const store = stores.load.state === 'ready' && storeId !== undefined ? stores.load.data.find((s) => s.id === storeId) : undefined;
  // The notices are read with the orders (lib/access.ts, and the server's scope): an account that may not open them is not asked for them.
  const { unread, refresh: refreshUnread } = useUnread(api, signedIn && !expired && store !== undefined && canOpen(store, 'notifications') ? storeId : undefined, route.screen);
  const reloadStores = stores.reload;
  locked.current = reloadStores;
  const panel: PanelContextValue = useMemo(() => ({ api, lang, setLang, notify, refreshUnread, refreshStores: reloadStores }), [api, lang, setLang, notify, refreshUnread, reloadStores]);

  // An entry opens on the store it is inside, not on a list of stores that has only that one in it.
  const entryStore = inEntry && stores.load.state === 'ready' ? stores.load.data[0] : undefined;
  useEffect(() => {
    if (entryStore !== undefined && route.screen === 'stores') go({ screen: 'home', storeId: entryStore.id });
  }, [entryStore, route.screen]);

  let body: ReactElement;
  if (!signedIn || expired) body = route.screen === 'invite' && !expired ? <InviteSignIn /> : <SignInScreen expired={expired} />;
  else if (route.screen === 'invite') body = <InviteScreen token={route.token} />;
  else if (route.screen === 'security') body = <SecurityScreen />;
  else if (route.screen === 'notFound') body = <NotFoundScreen />;
  else if (route.screen === 'stores') body = <StoresScreen stores={stores} />;
  else if (stores.load.state === 'loading') body = <Loading />;
  else if (stores.load.state === 'error') body = <LoadFailed error={stores.load.error} onRetry={stores.reload} />;
  else if (store === undefined) body = <NotFoundScreen />;
  else if (store.mfaRequired === true) body = <StoreLocked name={store.name} />;
  else if (!canOpen(store, route.screen)) body = <NoAccessScreen storeId={store.id} />;
  else body = <StoreContext.Provider value={store}>{screenOf(route, store)}</StoreContext.Provider>;

  return (
    <PanelContext.Provider value={panel}>
      <Shell unread={unread} route={route} store={signedIn && !expired ? store : undefined} email={signedIn && !expired ? email : undefined} toast={<Toast message={message} />}>
        {body}
      </Shell>
    </PanelContext.Provider>
  );
}
