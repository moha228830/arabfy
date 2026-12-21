// What every screen is handed: the typed API, the language of the interface, a way to say "saved", and the
// store being worked on once one is chosen.
import { createContext, useContext } from 'react';
import type { Api } from '../api/api.ts';
import type { StoreSummary } from '../api/schemas.ts';
import { t, type Lang, type MessageKey } from '../lib/i18n.ts';

export interface PanelContextValue {
  readonly api: Api;
  readonly lang: Lang;
  readonly setLang: (lang: Lang) => void;
  /** Tells the merchant something went well, in a polite live region. */
  readonly notify: (message: string) => void;
  /** Asks again for the unread count the frame shows; a screen calls it after it marked notices read. */
  readonly refreshUnread?: () => void;
  /** Asks again for the account's stores, for the name in the frame after a screen changed it. */
  readonly refreshStores?: () => void;
}

export const PanelContext = createContext<PanelContextValue | undefined>(undefined);
export const StoreContext = createContext<StoreSummary | undefined>(undefined);

export function usePanel(): PanelContextValue & { readonly tr: (key: MessageKey, gaps?: Readonly<Record<string, string | number>>) => string } {
  const panel = useContext(PanelContext);
  if (panel === undefined) throw new Error('usePanel outside a PanelContext');
  return { ...panel, tr: (key, gaps) => t(panel.lang, key, gaps) };
}

export function useStore(): StoreSummary {
  const store = useContext(StoreContext);
  if (store === undefined) throw new Error('useStore outside a StoreContext');
  return store;
}
