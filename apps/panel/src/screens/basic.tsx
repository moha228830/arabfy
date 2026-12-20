// The screens that need no data of their own: the list of stores, the overview of one store, the places that
// arrive later, and the messages for a missing session or a missing address.
import type { ReactElement } from 'react';
import type { StoreSummary } from '../api/schemas.ts';
import { named } from '../lib/i18n.ts';
import { hashOf, type Route, type SoonArea } from '../lib/router.ts';
import { usePanel } from '../ui/context.tsx';
import { Empty, Loaded, PageHead, StatusPill } from '../ui/parts.tsx';
import type { Loader } from '../ui/use-load.ts';

export function StoresScreen({ stores }: { readonly stores: Loader<readonly StoreSummary[]> }): ReactElement {
  const { tr, lang } = usePanel();
  return (
    <>
      <PageHead title={tr('stores.title')} />
      <Loaded loader={stores}>
        {(list) =>
          list.length === 0 ? (
            <Empty title={tr('stores.empty')} hint={tr('stores.empty.hint')}>
              <p>
                <a className="btn primary" href="/">
                  {tr('top.back')}
                </a>
              </p>
            </Empty>
          ) : (
            <div className="grid">
              {list.map((store) => (
                <a key={store.id} className="tile" href={hashOf({ screen: 'home', storeId: store.id })}>
                  <h2>{store.name}</h2>
                  <p>
                    {named(lang, 'role.', store.role)} · {named(lang, 'store.status.', store.status)}
                  </p>
                  <p>{tr('stores.currency', { currency: store.currency })}</p>
                </a>
              ))}
            </div>
          )
        }
      </Loaded>
    </>
  );
}

export function HomeScreen({ store }: { readonly store: StoreSummary }): ReactElement {
  const { tr, lang } = usePanel();
  const tiles: readonly (readonly [Route, 'nav.products' | 'nav.collections' | 'nav.content' | 'nav.submissions' | 'nav.media' | 'nav.orders' | 'nav.settings', 'home.products.desc' | 'home.collections.desc' | 'home.content.desc' | 'home.submissions.desc' | 'home.media.desc' | 'home.orders.desc' | 'home.settings.desc'])[] = [
    [{ screen: 'products', storeId: store.id }, 'nav.products', 'home.products.desc'],
    [{ screen: 'collections', storeId: store.id }, 'nav.collections', 'home.collections.desc'],
    [{ screen: 'content', storeId: store.id }, 'nav.content', 'home.content.desc'],
    [{ screen: 'submissions', storeId: store.id }, 'nav.submissions', 'home.submissions.desc'],
    [{ screen: 'media', storeId: store.id }, 'nav.media', 'home.media.desc'],
    [{ screen: 'orders', storeId: store.id }, 'nav.orders', 'home.orders.desc'],
    [{ screen: 'sales-settings', storeId: store.id }, 'nav.settings', 'home.settings.desc'],
  ];
  return (
    <>
      <PageHead title={store.name}>
        <StatusPill status={store.status} />
      </PageHead>
      <p className="hint">
        {tr('home.status', { status: named(lang, 'store.status.', store.status) })}
      </p>
      <div className="grid">
        {tiles.map(([route, title, description]) => (
          <a key={title} className="tile" href={hashOf(route)}>
            <h2>{tr(title)}</h2>
            <p>{tr(description)}</p>
          </a>
        ))}
      </div>
    </>
  );
}

const SOON_TITLE = { staff: 'nav.staff' } as const satisfies Record<SoonArea, 'nav.staff'>;

export function SoonScreen({ storeId, area }: { readonly storeId: string; readonly area: SoonArea }): ReactElement {
  const { tr } = usePanel();
  return (
    <>
      <PageHead title={tr(SOON_TITLE[area])}>
        <span className="pill">{tr('nav.soon')}</span>
      </PageHead>
      <Empty title={tr('soon.title')} hint={tr('soon.body')}>
        <p>
          <a className="btn bordered" href={hashOf({ screen: 'products', storeId })}>
            {tr('soon.link')}
          </a>
        </p>
      </Empty>
    </>
  );
}

export function NotFoundScreen(): ReactElement {
  const { tr } = usePanel();
  return (
    <>
      <PageHead title={tr('notfound.title')} />
      <Empty hint={tr('notfound.body')}>
        <p>
          <a className="btn bordered" href={hashOf({ screen: 'stores' })}>
            {tr('notfound.link')}
          </a>
        </p>
      </Empty>
    </>
  );
}

/** Shown in place of any screen when the page left no session, or the server says it has ended. */
export function SignInScreen({ expired }: { readonly expired: boolean }): ReactElement {
  const { tr } = usePanel();
  return (
    <>
      <PageHead title={tr(expired ? 'auth.expired.title' : 'auth.required.title')} />
      <Empty hint={tr('auth.required.body')}>
        <p>
          <a className="btn primary" href="/">
            {tr('auth.required.link')}
          </a>
        </p>
      </Empty>
    </>
  );
}
