// The panel: reads the address, the session and the language the page left in this browser, loads the
// merchant's stores and draws the screen the address names. It signs nobody in: with no token it says
// to sign in on the page (spec 8, 13.4).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { createApi } from './api/api.ts';
import { createHttp } from './api/http.ts';
import { assertNever } from './lib/never.ts';
import type { StoreSummary } from './api/schemas.ts';
import { t, type Lang } from './lib/i18n.ts';
import { readEntryToken, readLanguage, readToken, writeLanguage, applyDocumentLanguage } from './lib/session.ts';
import { useRoute } from './lib/use-route.ts';
import type { Route } from './lib/router.ts';
import { HomeScreen, NotFoundScreen, SignInScreen, SoonScreen, StoresScreen } from './screens/basic.tsx';
import { CollectionsScreen } from './screens/collections.tsx';
import { EntriesScreen, EntryScreen } from './screens/entries.tsx';
import { MediaScreen } from './screens/media.tsx';
import { OrderScreen } from './screens/order.tsx';
import { SheetScreen } from './screens/order-sheet.tsx';
import { CollectScreen, OrdersScreen } from './screens/orders.tsx';
import { ProductScreen } from './screens/product.tsx';
import { ProductsScreen } from './screens/products.tsx';
import { SalesSettingsScreen } from './screens/sales-settings.tsx';
import { SubmissionsScreen } from './screens/submissions.tsx';
import { ContentScreen, TypeScreen } from './screens/types.tsx';
import { PanelContext, StoreContext, type PanelContextValue } from './ui/context.tsx';
import { Loading, LoadFailed, Toast } from './ui/parts.tsx';
import { Shell } from './ui/shell.tsx';
import { useLoad } from './ui/use-load.ts';

const TOAST_MS = 5000;

function screenOf(route: Route, store: StoreSummary): ReactElement {
  switch (route.screen) {
    case 'home':
      return <HomeScreen store={store} />;
    case 'products':
      return <ProductsScreen />;
    case 'product-new':
      return <ProductScreen productId={undefined} />;
    case 'product':
      return <ProductScreen key={route.productId} productId={route.productId} />;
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
      return <OrdersScreen />;
    case 'to-collect':
      return <CollectScreen />;
    case 'order':
      return <OrderScreen key={route.orderId} orderId={route.orderId} />;
    case 'order-sheet':
      return <SheetScreen key={route.orderId} orderId={route.orderId} />;
    case 'sales-settings':
      return <SalesSettingsScreen />;
    case 'soon':
      return <SoonScreen storeId={route.storeId} area={route.area} />;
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
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // `fetch` is called through an arrow: handed over bare, the browser refuses it as called on the wrong object.
  const api = useMemo(
    () =>
      createApi(
        createHttp({
          fetch: (input, init) => globalThis.fetch(input, init),
          token: () => readEntryToken(globalThis.sessionStorage) ?? readToken(globalThis.localStorage),
          language: () => langRef.current,
          onUnauthorized: () => setExpired(true),
        }),
      ),
    [],
  );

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
  const stores = useLoad<readonly StoreSummary[]>(() => (signedIn ? api.stores.list() : Promise.resolve([])), `stores:${String(signedIn)}`);
  const account = useLoad(() => (signedIn ? api.account.me() : Promise.reject(new Error('no session'))), `account:${String(signedIn)}`);
  const email = account.load.state === 'ready' ? account.load.data.email : undefined;

  const panel: PanelContextValue = useMemo(() => ({ api, lang, setLang, notify }), [api, lang, setLang, notify]);
  const storeId = 'storeId' in route ? route.storeId : undefined;
  const store = stores.load.state === 'ready' && storeId !== undefined ? stores.load.data.find((s) => s.id === storeId) : undefined;

  let body: ReactElement;
  if (!signedIn || expired) body = <SignInScreen expired={expired} />;
  else if (route.screen === 'notFound') body = <NotFoundScreen />;
  else if (route.screen === 'stores') body = <StoresScreen stores={stores} />;
  else if (stores.load.state === 'loading') body = <Loading />;
  else if (stores.load.state === 'error') body = <LoadFailed error={stores.load.error} onRetry={stores.reload} />;
  else if (store === undefined) body = <NotFoundScreen />;
  else body = <StoreContext.Provider value={store}>{screenOf(route, store)}</StoreContext.Provider>;

  return (
    <PanelContext.Provider value={panel}>
      <Shell route={route} store={signedIn && !expired ? store : undefined} email={signedIn && !expired ? email : undefined} toast={<Toast message={message} />}>
        {body}
      </Shell>
    </PanelContext.Provider>
  );
}
