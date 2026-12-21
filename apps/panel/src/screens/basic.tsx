// The screens that need no data of their own: the list of stores, the places that
// arrive later, and the messages for a missing session or a missing address.
import type { ReactElement } from 'react';
import type { StoreSummary } from '../api/schemas.ts';
import { named } from '../lib/i18n.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel } from '../ui/context.tsx';
import { Empty, Loaded, PageHead } from '../ui/parts.tsx';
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

/** A screen the account's permissions do not reach: said plainly, not as a failed load. */
export function NoAccessScreen({ storeId }: { readonly storeId: string }): ReactElement {
  const { tr } = usePanel();
  return (
    <>
      <PageHead title={tr('noaccess.title')} />
      <Empty hint={tr('noaccess.body')}>
        <p>
          <a className="btn bordered" href={hashOf({ screen: 'home', storeId })}>
            {tr('noaccess.link')}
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
