// What one HTTP request learns about itself while it runs, for the line the server writes when it ends (spec 18.1):
// the store it resolved. A use case that resolves a store says so here; the server reads it at the end of the request.
// The scope is carried by AsyncLocalStorage, so it follows awaits and never leaks between requests.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestScope {
  storeId?: string;
}

// disposable-cache: a carrier bound to one request's async context; it holds nothing once the request ends.
const scope = new AsyncLocalStorage<RequestScope>();

/** Runs `next` inside a fresh scope and returns it: the server calls this at the start of a request and keeps the scope for its end. */
export function runInRequestScope(next: () => void): RequestScope {
  const fresh: RequestScope = {};
  scope.run(fresh, next);
  return fresh;
}

/** Says which store the running request is for. The first store named wins; outside a request nothing happens. */
export function noteRequestStore(storeId: string): void {
  const running = scope.getStore();
  if (running !== undefined) running.storeId ??= storeId;
}
