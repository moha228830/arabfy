// The only way the code makes a Set-Cookie value (spec §4.2, §8). Every cookie
// carries the `__Host-` prefix, `Path=/` and `Secure`, and never `Domain`:
// the options type has no field for any of those, so no caller can change
// them. The result is a `SetCookieHeader`, which only this module can create,
// and the HTTP layer accepts nothing else.

export const COOKIE_KINDS = ['session', 'csrf', 'cart', 'checkout'] as const;
export type CookieKind = (typeof COOKIE_KINDS)[number];

interface KindPolicy {
  readonly httpOnly: boolean;
  readonly sameSite: 'Strict' | 'Lax';
}

// session: the admin session (HttpOnly, Strict, spec §8).
// csrf: the token the admin page copies into a header, so script must read it.
// cart, checkout: Lax, because a shopper arrives from a link on another site
// (store to checkout host) and the cart has to come along on that navigation.
const POLICY: Readonly<Record<CookieKind, KindPolicy>> = {
  session: { httpOnly: true, sameSite: 'Strict' },
  csrf: { httpOnly: false, sameSite: 'Strict' },
  cart: { httpOnly: true, sameSite: 'Lax' },
  checkout: { httpOnly: true, sameSite: 'Lax' },
};

export const HOST_PREFIX = '__Host-';

// The finished header. Its constructor is private, so the only way to hold one
// is to go through the builders below.
export class SetCookieHeader {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static fromParts(parts: readonly string[]): SetCookieHeader {
    return new SetCookieHeader(parts.join('; '));
  }
}

export interface CookieSpec {
  readonly kind: CookieKind;
  // Without the prefix: the builder adds it.
  readonly name: string;
  readonly value: string;
  readonly maxAgeSeconds?: number;
}

const NAME = /^[A-Za-z0-9_]+$/;
// cookie-octet from RFC 6265, without the quote character: no whitespace,
// control characters, `"`, `,`, `;` or `\`.
const VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/;

function build(spec: CookieSpec, value: string, maxAgeSeconds: number | undefined): SetCookieHeader {
  if (!NAME.test(spec.name)) throw new Error('cookie name must be letters, digits or underscore');
  const policy = POLICY[spec.kind];
  const parts = [`${HOST_PREFIX}${spec.name}=${value}`, 'Path=/', 'Secure'];
  if (policy.httpOnly) parts.push('HttpOnly');
  parts.push(`SameSite=${policy.sameSite}`);
  if (maxAgeSeconds !== undefined) parts.push(`Max-Age=${maxAgeSeconds}`);
  return SetCookieHeader.fromParts(parts);
}

export function buildSetCookie(spec: CookieSpec): SetCookieHeader {
  if (!VALUE.test(spec.value)) throw new Error('cookie value has a character that is not allowed');
  const age = spec.maxAgeSeconds;
  if (age !== undefined && (!Number.isInteger(age) || age < 0)) {
    throw new Error('cookie lifetime must be a whole number of seconds, zero or more');
  }
  return build(spec, spec.value, age);
}

// Tells the browser to drop the cookie; the flags match, as a browser only
// replaces a cookie set with the same name and attributes.
export function buildClearCookie(spec: Pick<CookieSpec, 'kind' | 'name'>): SetCookieHeader {
  return build({ ...spec, value: '' }, '', 0);
}

export interface ParsedSetCookie {
  readonly name: string;
  readonly value: string;
  // Attribute names lowercased; flags map to ''.
  readonly attributes: ReadonlyMap<string, string>;
}

// For tests and the HTTP layer's own checks.
export function parseSetCookie(header: string): ParsedSetCookie {
  const [pair = '', ...rest] = header.split('; ');
  const eq = pair.indexOf('=');
  const attributes = new Map<string, string>();
  for (const part of rest) {
    const at = part.indexOf('=');
    if (at === -1) attributes.set(part.toLowerCase(), '');
    else attributes.set(part.slice(0, at).toLowerCase(), part.slice(at + 1));
  }
  return { name: pair.slice(0, eq), value: pair.slice(eq + 1), attributes };
}

/** Does a request's Cookie header hold a cookie of one person: the session, its token, the cart or the checkout? Any other cookie (an analytics id) says nothing about who asks. */
export function carriesPersonalCookie(header: string | undefined): boolean {
  if (header === undefined) return false;
  const personal = new Set(COOKIE_KINDS.map((kind) => `${HOST_PREFIX}${kind}`));
  return header.split(';').some((part) => personal.has(part.slice(0, Math.max(part.indexOf('='), 0)).trim()));
}
