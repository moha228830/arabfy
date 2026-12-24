// The admin host's cookie session guard (spec 8, 17). The admin panel is a new
// application, so it is built the strict way: a `__Host-` HttpOnly SameSite=Strict
// session cookie, and on every request that changes data BOTH the session's CSRF
// token in a header AND an Origin that is the admin host's own. A request on any
// other host is answered as if the route were not there, and a bearer token is
// no key to a cookie route (nor a cookie to a bearer route: the server only asks
// this guard for routes declared with `credential: 'admin_cookie'`).
import { timingSafeEqual } from 'node:crypto';
import type { Principal } from '../actor.ts';
import { AppError } from '../errors.ts';
import { buildSetCookie, HOST_PREFIX, type SetCookieHeader } from './cookies.ts';
import { classifyHost, normalizeHostHeader, type HostConfig } from './hosts.ts';
import type { RequestHeaders } from './routes.ts';
import { adminOrigin, type UrlConfig } from './urls.ts';

export const SESSION_COOKIE = `${HOST_PREFIX}session`;
export const CSRF_HEADER = 'x-csrf-token';

export interface AdminSession {
  readonly principal: Principal;
  /** Bound to the session: the page reads it from the `__Host-csrf` cookie and sends it back in a header. */
  readonly csrfToken: string;
}

/** Implemented by the identity module's admin sessions (m7). Looks a token up and refreshes its idle timer. */
export interface AdminSessionStore {
  find(token: string): Promise<AdminSession | undefined>;
}

export interface AdminSessionGuardOptions {
  readonly sessions: AdminSessionStore;
  readonly hosts: HostConfig;
  readonly urls: UrlConfig;
}

export interface AdminRequestView {
  readonly method: string;
  readonly headers: RequestHeaders;
}

export interface AdminSessionGuard {
  /** The platform admin behind the request; throws an AppError for anything less. */
  authenticate(request: AdminRequestView): Promise<Principal>;
}

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at === -1) continue;
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function createAdminSessionGuard(options: AdminSessionGuardOptions): AdminSessionGuard {
  const expectedOrigin = adminOrigin(options.urls);
  return {
    async authenticate(request) {
      const host = classifyHost(normalizeHostHeader(single(request.headers.host)), options.hosts);
      if (host.kind !== 'admin') throw new AppError('not_found', 'route.not_found');
      const token = cookieValue(single(request.headers.cookie), SESSION_COOKIE);
      if (token === undefined || token === '') throw new AppError('unauthenticated', 'auth.required');
      const session = await options.sessions.find(token);
      if (session === undefined) throw new AppError('unauthenticated', 'auth.invalid');
      if (!SAFE_METHODS.has(request.method)) {
        // Origin first: a forged cross-site request is refused before its token is looked at.
        if (single(request.headers.origin) !== expectedOrigin) throw new AppError('forbidden', 'csrf.origin');
        const sent = single(request.headers[CSRF_HEADER]);
        if (sent === undefined || !sameSecret(sent, session.csrfToken)) throw new AppError('forbidden', 'csrf.token');
      }
      return session.principal;
    },
  };
}

/** The two cookies a new admin session sets: the HttpOnly session and the readable CSRF copy. */
export function adminSessionCookies(
  sessionToken: string,
  csrfToken: string,
  maxAgeSeconds: number,
): { readonly session: SetCookieHeader; readonly csrf: SetCookieHeader } {
  return {
    session: buildSetCookie({ kind: 'session', name: 'session', value: sessionToken, maxAgeSeconds }),
    csrf: buildSetCookie({ kind: 'csrf', name: 'csrf', value: csrfToken, maxAgeSeconds }),
  };
}
