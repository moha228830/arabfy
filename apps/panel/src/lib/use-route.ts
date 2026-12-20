// The current address of the panel, read from the hash and kept in step with it. A screen changes address
// with `go`, which writes the hash; the browser's back button then works as the merchant expects.
import { useEffect, useState } from 'react';
import { hashOf, parseHash, type Route } from './router.ts';

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(globalThis.location.hash));
  useEffect(() => {
    const onChange = (): void => setRoute(parseHash(globalThis.location.hash));
    globalThis.addEventListener('hashchange', onChange);
    return () => globalThis.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function go(route: Route): void {
  globalThis.location.hash = hashOf(route);
}
