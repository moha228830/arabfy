// Loading a screen's data: loading, error and ready are the three states a screen draws (spec 13.6), and a
// slow answer for a screen the merchant has already left is thrown away instead of drawn.
import { useCallback, useEffect, useRef, useState } from 'react';

export type Load<T> = { readonly state: 'loading' } | { readonly state: 'error'; readonly error: unknown } | { readonly state: 'ready'; readonly data: T };

export interface Loader<T> {
  readonly load: Load<T>;
  /** Asks again, keeping what is drawn until the new answer comes. */
  readonly reload: () => void;
  /** Puts a value the screen already has (the answer of a save) in place of the loaded one. */
  readonly set: (data: T) => void;
}

export function useLoad<T>(fetcher: () => Promise<T>, key: string): Loader<T> {
  const [load, setLoad] = useState<Load<T>>({ state: 'loading' });
  const [round, setRound] = useState(0);
  const latest = useRef(fetcher);
  latest.current = fetcher;

  useEffect(() => {
    let current = true;
    setLoad((was) => (was.state === 'ready' && round > 0 ? was : { state: 'loading' }));
    latest.current().then(
      (data) => {
        if (current) setLoad({ state: 'ready', data });
      },
      (error: unknown) => {
        if (current) setLoad({ state: 'error', error });
      },
    );
    return () => {
      current = false;
    };
  }, [key, round]);

  const reload = useCallback(() => setRound((n) => n + 1), []);
  const set = useCallback((data: T) => setLoad({ state: 'ready', data }), []);
  return { load, reload, set };
}
