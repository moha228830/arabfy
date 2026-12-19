import { describe, expect, it } from 'vitest';
import {
  COOKIE_KINDS,
  buildClearCookie,
  buildSetCookie,
  parseSetCookie,
} from '../../src/kernel/http/cookies.ts';
import type { CookieKind } from '../../src/kernel/http/cookies.ts';

const sample = (kind: CookieKind): string =>
  buildSetCookie({ kind, name: 'x', value: 'abc123', maxAgeSeconds: 3600 }).value;

describe('SEC-9: every cookie the system issues', () => {
  it.each(COOKIE_KINDS)('%s cookie carries __Host-, Secure, Path=/ and no Domain', (kind) => {
    const parsed = parseSetCookie(sample(kind));
    expect(parsed.name.startsWith('__Host-')).toBe(true);
    expect(parsed.attributes.has('secure')).toBe(true);
    expect(parsed.attributes.get('path')).toBe('/');
    expect(parsed.attributes.has('domain')).toBe(false);
    expect(sample(kind).toLowerCase()).not.toContain('domain');
  });

  it('the session and CSRF-free kinds are HttpOnly; admin session is Strict', () => {
    for (const kind of ['session', 'cart', 'checkout'] as const) {
      expect(parseSetCookie(sample(kind)).attributes.has('httponly'), kind).toBe(true);
    }
    expect(parseSetCookie(sample('session')).attributes.get('samesite')).toBe('Strict');
  });

  it('every kind states a SameSite value', () => {
    for (const kind of COOKIE_KINDS) {
      expect(['Strict', 'Lax']).toContain(parseSetCookie(sample(kind)).attributes.get('samesite'));
    }
  });

  it('the CSRF token cookie is readable by the page script', () => {
    expect(parseSetCookie(sample('csrf')).attributes.has('httponly')).toBe(false);
  });

  it('a cookie that clears itself keeps the same flags', () => {
    for (const kind of COOKIE_KINDS) {
      const cleared = buildClearCookie({ kind, name: 'x' }).value;
      const parsed = parseSetCookie(cleared);
      expect(parsed.name).toBe('__Host-x');
      expect(parsed.attributes.has('secure')).toBe(true);
      expect(parsed.attributes.get('path')).toBe('/');
      expect(parsed.attributes.has('domain')).toBe(false);
      expect(parsed.attributes.get('max-age')).toBe('0');
    }
  });

  it('refuses a name that already carries the prefix, or is not a token', () => {
    expect(() => buildSetCookie({ kind: 'cart', name: '__Host-cart', value: 'v' })).toThrow();
    expect(() => buildSetCookie({ kind: 'cart', name: 'a;b', value: 'v' })).toThrow();
    expect(() => buildSetCookie({ kind: 'cart', name: '', value: 'v' })).toThrow();
  });

  it('refuses a value that could smuggle an attribute', () => {
    for (const value of ['a;Domain=x', 'a b', 'a,b', 'a\r\nSet-Cookie: x=y', 'é', '"q"']) {
      expect(() => buildSetCookie({ kind: 'cart', name: 'c', value }), value).toThrow();
    }
  });

  it('refuses a bad lifetime', () => {
    expect(() => buildSetCookie({ kind: 'cart', name: 'c', value: 'v', maxAgeSeconds: -1 })).toThrow();
    expect(() => buildSetCookie({ kind: 'cart', name: 'c', value: 'v', maxAgeSeconds: 1.5 })).toThrow();
  });

  it('the type of the options leaves no way to pass Domain, Path or Secure', () => {
    expect(neverCalled).toBeTypeOf('function');
  });
});

// Compile-time only: never called, so nothing runs; the build fails if an expect-error
// directive below stops being an error.
function neverCalled(): void {
  // @ts-expect-error Domain is not an option: the builder never sets it
  buildSetCookie({ kind: 'cart', name: 'c', value: 'v', domain: 'stores.localhost' });
  // @ts-expect-error Path is not an option
  buildSetCookie({ kind: 'cart', name: 'c', value: 'v', path: '/x' });
  // @ts-expect-error Secure is not an option
  buildSetCookie({ kind: 'cart', name: 'c', value: 'v', secure: false });
  // @ts-expect-error a bare string is not a cookie kind
  buildSetCookie({ kind: 'anything', name: 'c', value: 'v' });
}
