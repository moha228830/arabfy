// The content security policy of every storefront response (spec 11.3). One
// string, built from the same address config as every other URL, so the scheme
// and domains are written nowhere by hand.
import { checkoutOrigin, mediaOrigin, platformOrigin, type UrlConfig } from '../../../../kernel/http/urls.ts';

export function storefrontCsp(urls: UrlConfig): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' ${mediaOrigin(urls)}`,
    "font-src 'self'",
    "connect-src 'self'",
    `form-action 'self' ${checkoutOrigin(urls)}`,
    "base-uri 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    `frame-ancestors ${platformOrigin(urls)}`,
  ].join('; ');
}
