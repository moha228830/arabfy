// The two links in the top bar that take the merchant out of the panel: to the store as customers see it, and to the
// page builder on the main page. The address is read with the profile, so an account that may not open the general
// settings has neither link: both lead to what only such an account may change.
import type { ReactElement } from 'react';
import type { StoreSummary } from '../api/schemas.ts';
import { canOpen } from '../lib/access.ts';
import { usePanel } from './context.tsx';
import { useLoad } from './use-load.ts';

export function StoreLinks({ store }: { readonly store: StoreSummary }): ReactElement {
  const { tr } = usePanel();
  if (!canOpen(store, 'store-settings')) return <></>;
  return (
    <>
      <StoreAddress storeId={store.id} />
      <a className="btn bordered" href={`/#/p/${encodeURIComponent(store.id)}`}>
        {tr('top.builder')}
      </a>
    </>
  );
}

function StoreAddress({ storeId }: { readonly storeId: string }): ReactElement | null {
  const { api, tr } = usePanel();
  const profile = useLoad(() => api.profile.get(storeId), `profile:${storeId}`);
  if (profile.load.state !== 'ready') return null;
  return (
    <a className="btn bordered" href={profile.load.data.address} target="_blank" rel="noopener noreferrer">
      {tr('top.store')}
    </a>
  );
}
