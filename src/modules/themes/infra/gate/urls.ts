// What counts as a URL that leaves the platform (spec §11.5 b9): anything with
// a host, whether written with a scheme or protocol-relative. A path, a
// fragment, `mailto:` and `tel:` stay on the platform or leave nothing behind.

/** Entities in attribute values, decoded as a browser would before it reads the URL. */
export function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);?/giu, (_, hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)))
    .replace(/&#(\d+);?/gu, (_, dec: string) => String.fromCodePoint(Math.min(parseInt(dec, 10), 0x10ffff)))
    .replace(/&colon;/giu, ':')
    .replace(/&sol;/giu, '/')
    .replace(/&amp;/giu, '&');
}

/** A URL with the whitespace and control characters browsers ignore inside a scheme removed. */
const squeeze = (url: string): string => Array.from(decodeEntities(url)).filter((ch) => (ch.codePointAt(0) ?? 0) > 0x20 && ch !== '\x7f').join('');

export function isExternalUrl(url: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:)?\/\//iu.test(squeeze(url));
}

/**
 * The one address a theme may link to off the platform (spec 10.5): WhatsApp's own `https://wa.me/<number>`.
 * It is a link a shopper follows, never something the page loads, so only the `href` of an `<a>` may use it
 * (html-scan.ts). The host must end at the slash: `wa.me.evil.test`, `wa.me@evil.test` and `wa.me\\@evil.test` are not it.
 */
export function isWhatsappLink(url: string): boolean {
  return /^https:\/\/wa\.me\//iu.test(squeeze(url));
}

export function isScriptUrl(url: string): boolean {
  return /^(?:javascript|vbscript):/iu.test(squeeze(url));
}
