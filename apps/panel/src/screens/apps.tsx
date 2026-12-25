// The «التطبيقات» screen (spec 18.4): the apps that serve this store, each with its state and the steps of its life. Own apps only:
// there is no store of third-party apps.
import type { ReactElement } from 'react';
import type { AppsList } from '../api/apps-api.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { AppCard } from './app-card.tsx';

export function AppsScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad<AppsList>(() => api.apps.list(store.id), store.id);
  return (
    <>
      <PageHead title={tr('apps.title')} />
      <p className="hint page-hint">{tr('apps.hint')}</p>
      <Loaded loader={loader}>
        {(list) =>
          list.apps.length === 0 ? (
            <Empty title={tr('apps.empty')} />
          ) : (
            list.apps.map((app) => <AppCard key={app.id} app={app} onChange={(next) => loader.set({ apps: list.apps.map((a) => (a.id === next.id ? next : a)) })} />)
          )
        }
      </Loaded>
    </>
  );
}
