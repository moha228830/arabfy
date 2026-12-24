// What the server tells whoever watches it about each request (spec 18.1): one call when a request starts and one when it
// ends. The kernel only reports; the program decides what to do with it (a log line, a metric). A request's own store, if
// it resolved one, is in the record; the metric side never reads it (no store in any metric label).
export interface RequestRecord {
  /** Which listener took the request: `app`, `storefront`, ... */
  readonly listener: string;
  readonly requestId: string;
  /** The store the request resolved, when it did. */
  readonly storeId?: string;
  /** The route as declared (`/v1/stores/:storeId/products`), or `unmatched`; never the path the caller wrote. */
  readonly route: string;
  readonly method: string;
  /** The status sent; 499 when the caller left before the answer was complete. */
  readonly status: number;
  readonly durationMs: number;
}

export interface RequestTelemetry {
  begin(listener: string): void;
  end(record: RequestRecord): void;
}

/** A route nobody declared (a 404 from the router): its path is whatever the caller typed, so it has no name. */
export const UNMATCHED_ROUTE = 'unmatched';
/** nginx's word for a caller that hung up: the answer was not delivered. */
export const CLIENT_CLOSED_STATUS = 499;

export function combineTelemetry(...parts: readonly RequestTelemetry[]): RequestTelemetry {
  return {
    begin: (listener) => parts.forEach((part) => part.begin(listener)),
    end: (record) => parts.forEach((part) => part.end(record)),
  };
}
