// What the storefront's pixel tag says (spec 18.16). The tag is data only: the script that reads it is the platform's, so
// no merchant text reaches the page but an ID that matched its app's shape.
export type Loader = 'meta' | 'tiktok' | 'snap' | 'google';

export interface PolicySources {
  readonly script: readonly string[];
  readonly connect: readonly string[];
  readonly img: readonly string[];
  readonly frame: readonly string[];
}

/** One pixel app as the module needs it (the apps of src/apps fit it). */
export interface PixelDefinition {
  readonly appId: string;
  readonly loader: Loader;
  readonly idField: string;
  csp(id: string): PolicySources;
}

export interface StorePixels {
  readonly ids: Readonly<Partial<Record<Loader, string>>>;
  readonly banner: boolean;
  readonly sources: PolicySources;
}

export interface PageEvent {
  /** `home`, `product`, `collection`, `cart`, `search`, `page`, `checkout` or `thanks`; `other` for a page that is none. */
  readonly page: string;
  readonly product?: { readonly id: string; readonly value: number | undefined; readonly currency: string | undefined } | undefined;
  readonly checkout?: { readonly value: number | undefined; readonly currency: string } | undefined;
  /** The order whose Purchase the browser may claim, named by its claim: the order id and a one-way digest of its tracking token, never the token. */
  readonly order?: { readonly claim: string } | undefined;
}

export const PIXEL_SCRIPT_PATH = '/_px/p.js';
export const PIXEL_CLAIM_PATH = '/_px/claim';
/** The page, on the store's own address, that carries the tag for a page of the checkout host (whose address holds a secret token). */
export const PIXEL_FRAME_PATH = '/_px/frame';

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text: string): string => text.replace(/[&<>"']/gu, (char) => ESCAPES[char] ?? char);

/** The tag for the head of a page of this store. */
export function pixelTag(pixels: StorePixels, event: PageEvent, context: { readonly language: 'ar' | 'en'; readonly subdomain: string; readonly cookieDomain: string; readonly frame?: boolean }): string {
  const config = {
    i: pixels.ids,
    b: pixels.banner,
    l: context.language,
    s: context.subdomain,
    d: context.cookieDomain,
    p: event.page,
    ...(context.frame === true ? { f: 1 } : {}),
    ...(event.product === undefined ? {} : { pr: event.product }),
    ...(event.checkout === undefined ? {} : { co: event.checkout }),
    ...(event.order === undefined ? {} : { o: event.order }),
  };
  return `<script src="${PIXEL_SCRIPT_PATH}" defer data-cfg="${escape(JSON.stringify(config))}"></script>`;
}

/** Puts the tag at the end of the page's head, or before the page's end when it has no head. */
export function withPixelTag(html: string, tag: string): string {
  const at = html.indexOf('</head>');
  return at === -1 ? `${tag}${html}` : `${html.slice(0, at)}${tag}${html.slice(at)}`;
}

/**
 * The hidden frame a checkout-host page carries instead of the tag. The providers' libraries run on the store's own address,
 * a different origin, so they cannot read the page's address or its form, and the frame is asked for without a referrer.
 */
export function pixelFrame(src: string): string {
  return `<iframe src="${escape(src)}" title="" hidden width="0" height="0" tabindex="-1" aria-hidden="true" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin"></iframe>`;
}

/** Puts the frame just before the body's end, or at the page's end when it has none. */
export function withPixelFrame(html: string, frame: string): string {
  const at = html.lastIndexOf('</body>');
  return at === -1 ? `${html}${frame}` : `${html.slice(0, at)}${frame}${html.slice(at)}`;
}
