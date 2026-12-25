// The two links in the top bar that take the merchant out of the panel: to the store as customers see it, and to the
// page builder on the main page. The address is read once per store; a reader who may not read the profile still
// gets the builder link and no word about the missing one.
import type { ReactElement } from 'react';
import { usePanel } from './context.tsx';
import { useLoad } from './use-load.ts';

export function StoreLinks({ storeId }: { readonly storeId: string }): ReactElement {
  const { api, tr } = usePanel();
  const profile = useLoad(() => api.profile.get(storeId), `profile:${storeId}`);
  return (
    <>
      {profile.load.state === 'ready' ? (
        <a className="btn bordered" href={profile.load.data.address} target="_blank" rel="noopener noreferrer">
          {tr('top.store')}
        </a>
      ) : null}
      <a className="btn bordered" href={`/#/p/${encodeURIComponent(storeId)}`}>
        {tr('top.builder')}
      </a>
    </>
  );
}
