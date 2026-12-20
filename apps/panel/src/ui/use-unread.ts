// The number of unread notices of the store, for the badge in the frame. It is asked again when the store or
// the screen changes and when a screen says it marked something read; the last answer stays drawn while the
// next is on its way, and a failure draws nothing (a badge must never be the reason a screen looks broken).
import { useCallback, useEffect, useState } from 'react';
import type { Api } from '../api/api.ts';

export function useUnread(api: Api, storeId: string | undefined, screen: string): { readonly unread: number | undefined; readonly refresh: () => void } {
  const [unread, setUnread] = useState<number | undefined>(undefined);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (storeId === undefined) {
      setUnread(undefined);
      return undefined;
    }
    let current = true;
    api.notifications.list(storeId, { limit: 1 }).then(
      (page) => {
        if (current) setUnread(page.unread);
      },
      () => {
        if (current) setUnread(undefined);
      },
    );
    return () => {
      current = false;
    };
  }, [api, storeId, screen, round]);
  const refresh = useCallback(() => setRound((n) => n + 1), []);
  return { unread, refresh };
}
