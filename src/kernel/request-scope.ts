// What one HTTP request learns about itself while it runs, for the line the server writes when it ends (spec 18.1):
// the store it resolved. A use case that resolves a store says so here; the server reads it at the end of the request.
// The scope also carries the trace id (OBS-3): the request id, which the outbox stores with each event and restores when
// a consumer runs, so one id follows the work from the request to the provider call it caused.
// The scope is carried by AsyncLocalStorage, so it follows awaits and never leaks between requests.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestScope {
  storeId?: string;
  readonly traceId?: string;
}

/** The all-zero scope of a transaction that touches only platform tables: it names no store. */
const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';

// disposable-cache: a carrier bound to one request's async context; it holds nothing once the request ends.
const scope = new AsyncLocalStorage<RequestScope>();

/** Runs `next` inside a fresh scope and returns it: the server calls this at the start of a request and keeps the scope for its end. */
export function runInRequestScope(next: () => void, traceId?: string): RequestScope {
  const fresh: RequestScope = traceId === undefined ? {} : { traceId };
  scope.run(fresh, next);
  return fresh;
}

/** Says which store the running request is for. The first store named wins; outside a request nothing happens. */
export function noteRequestStore(storeId: string): void {
  const running = scope.getStore();
  if (running !== undefined && storeId !== PLATFORM_SCOPE) running.storeId ??= storeId;
}

/** Runs `work` as part of the trace `traceId`: how a consumer or a job continues the request that caused it. */
export function runInTrace<T>(traceId: string | undefined, work: () => T): T {
  return scope.run(traceId === undefined ? {} : { traceId }, work);
}

/** The trace id of the running request, event or job; undefined outside one. */
export function currentTraceId(): string | undefined {
  return scope.getStore()?.traceId;
}
