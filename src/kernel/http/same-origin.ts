// Did this browser request come from a page of another origin? Every page of a store address sends
// `Referrer-Policy: no-referrer` (spec 17), and with it a browser writes `Origin: null` on its own form posts, so the
// origin cannot be read from `Origin`. `Sec-Fetch-Site` says it instead (spec 10, the checkout page). Without it, any
// `Origin` but our own is refused, `null` included (it may be a sandboxed frame of any site); a request with no Origin
// is not a browser form and carries no shopper's cookie.
import type { IncomingHttpHeaders } from 'node:http';

export function fromOtherSite(request: { readonly headers: IncomingHttpHeaders }, ownOrigin: string): boolean {
  const site = request.headers['sec-fetch-site'];
  if (typeof site === 'string') return site !== 'same-origin';
  const from = request.headers.origin;
  return from !== undefined && from !== ownOrigin;
}
