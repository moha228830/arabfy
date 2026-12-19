// The storefront's Content-Security-Policy (spec §11.3), built from the three
// names it depends on. The gate serves every page with it, so a theme that
// breaks the policy shows a CSP error in the console and fails b7.
export interface CspHosts {
  readonly scheme: 'https' | 'http';
  /** The stores' domain: `media.<it>` serves images, `checkout.<it>` takes the checkout form. */
  readonly storesDomain: string;
  /** The platform's domain, the only site allowed to frame a preview. */
  readonly platformDomain: string;
}

export function storefrontCsp(hosts: CspHosts): string {
  const { scheme, storesDomain, platformDomain } = hosts;
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' ${scheme}://media.${storesDomain}`,
    "font-src 'self'",
    "connect-src 'self'",
    `form-action 'self' ${scheme}://checkout.${storesDomain}`,
    "base-uri 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    `frame-ancestors ${scheme}://${platformDomain}`,
  ].join('; ');
}

/** The origin the gate serves pages from. `.invalid` never resolves, so nothing here can reach a real host. */
export const GATE_ORIGIN = 'https://gate.invalid';

export const GATE_CSP = storefrontCsp({ scheme: 'https', storesDomain: 'gate.invalid', platformDomain: 'gate.invalid' });
