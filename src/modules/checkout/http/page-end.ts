// The end of a checkout-host page (spec 10.4, 18.16): what another module adds there, given the page's facts. The page is
// never read back to find them: the routes that draw it know them, and hand them over typed.
/** What a checkout-host page is, as the module that adds to it needs to know. */
export interface PageEndFacts {
  /** The checkout form, an order's own page, or the lookup by number and phone. */
  readonly page: 'checkout' | 'thanks' | 'track';
  readonly subdomain: string;
  readonly language: 'ar' | 'en';
  /** An order's tracking token: on its own page only. It stays on the server; a module must not put it in what it adds. */
  readonly token?: string | undefined;
  /** The total the checkout form shows, in minor units, with its currency: on the checkout form only. */
  readonly total?: { readonly minor: string; readonly currency: string } | undefined;
}

/** What is added: HTML, already escaped, put just before the body's end, and the frame sources the page's policy opens for it. */
export interface PageEnd {
  readonly html: string;
  readonly frameSources: readonly string[];
}

export type PageEndSlot = (facts: PageEndFacts) => Promise<PageEnd | undefined>;

/** The policy with the frame sources opened, and the page with the HTML before its body's end. */
export function withPageEnd(policy: string, body: string, end: PageEnd | undefined): { readonly policy: string; readonly body: string } {
  if (end === undefined) return { policy, body };
  const frames = end.frameSources.length === 0 ? policy : `${policy}; frame-src ${end.frameSources.join(' ')}`;
  const at = body.lastIndexOf('</body>');
  return { policy: frames, body: at === -1 ? `${body}${end.html}` : `${body.slice(0, at)}${end.html}${body.slice(at)}` };
}
