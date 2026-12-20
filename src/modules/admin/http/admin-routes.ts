// The admin host's routes (spec 8, 13.5), all under /v1/admin. Sign-in is public (there is no session
// yet) but it answers only on the admin host and only to a request whose Origin is the admin host's own.
// Every other route is `platform_admin` with the admin cookie session: the kernel guard asks for the
// cookie, and for a write the CSRF token and the Origin, before any handler runs (SEC-2).
import { z } from 'zod';
import { AppError } from '../../../kernel/errors.ts';
import { adminSessionCookies, SESSION_COOKIE } from '../../../kernel/http/admin-session.ts';
import { buildClearCookie } from '../../../kernel/http/cookies.ts';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import { adminOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import { ADMIN_SESSION_COOKIE_SECONDS, type Admin } from '../application/service.ts';

export type AdminApi = Pick<
  Admin,
  'signIn' | 'signOut' | 'whoAmI' | 'searchStores' | 'storeDetail' | 'approveStore' | 'suspendStore' | 'reinstateStore' | 'enterStore' | 'leaveStore'
>;

export interface AdminRoutesDeps {
  readonly admin: AdminApi;
  readonly urls: UrlConfig;
}

const ADMIN = { kind: 'platform_admin', credential: 'admin_cookie' } as const;

const LOGIN = z.strictObject({
  email: z.string().max(254),
  password: z.string().min(1).max(1024),
  code: z.string().max(16).optional(),
  recoveryCode: z.string().max(32).optional(),
});
const STORE_QUERY = z.object({
  q: z.string().max(80).optional(),
  status: z.enum(['pending_review', 'active', 'suspended', 'closed', 'deleted']).optional(),
  limit: z.coerce.number().int().optional(),
  offset: z.coerce.number().int().optional(),
});
const STORE_PARAMS = z.object({ storeId: z.string().max(64) });
const SUSPEND = z.strictObject({ reason: z.string().max(1000) });
const ENTER = z.strictObject({ reason: z.string().max(1000), code: z.string().max(16) });

function cookieToken(header: string | undefined): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === SESSION_COOKIE) return part.slice(at + 1).trim();
  }
  return undefined;
}

export function adminRoutes({ admin, urls }: AdminRoutesDeps): RoutePlugin {
  return (routes) => {
    routes.post('/v1/admin/login', { kind: 'public' }, async ({ request, reply }) => {
      // Only the admin host answers, and only to its own page: a form on another site gets nothing (login CSRF).
      if (classifyHost(normalizeHostHeader(request.headers.host), urls).kind !== 'admin') throw new AppError('not_found', 'route.not_found');
      if (request.headers.origin !== adminOrigin(urls)) throw new AppError('forbidden', 'csrf.origin');
      const body = parseInput(LOGIN, request.body);
      const result = await admin.signIn({ ...body, ip: request.ip });
      if (result.status !== 'ok') return result;
      const cookies = adminSessionCookies(result.sessionToken, result.csrfToken, ADMIN_SESSION_COOKIE_SECONDS);
      void reply.header('set-cookie', [cookies.session.value, cookies.csrf.value]);
      return { status: 'ok', ...(result.recoveryCodes === undefined ? {} : { recoveryCodes: result.recoveryCodes }) };
    });

    routes.post('/v1/admin/logout', ADMIN, async ({ request, reply }) => {
      const token = cookieToken(request.headers.cookie);
      if (token !== undefined) await admin.signOut(token);
      void reply.header('set-cookie', [buildClearCookie({ kind: 'session', name: 'session' }).value, buildClearCookie({ kind: 'csrf', name: 'csrf' }).value]);
    });

    routes.get('/v1/admin/me', ADMIN, ({ principal }) => admin.whoAmI(principal));

    routes.get('/v1/admin/stores', ADMIN, ({ principal, request }) => admin.searchStores(principal, parseInput(STORE_QUERY, request.query)));
    routes.get('/v1/admin/stores/:storeId', ADMIN, ({ principal, request }) => admin.storeDetail(principal, parseInput(STORE_PARAMS, request.params).storeId));
    routes.post('/v1/admin/stores/:storeId/approve', ADMIN, ({ principal, request }) => admin.approveStore(principal, parseInput(STORE_PARAMS, request.params).storeId));
    routes.post('/v1/admin/stores/:storeId/suspend', ADMIN, ({ principal, request }) =>
      admin.suspendStore(principal, parseInput(STORE_PARAMS, request.params).storeId, parseInput(SUSPEND, request.body)),
    );
    routes.post('/v1/admin/stores/:storeId/reinstate', ADMIN, ({ principal, request }) => admin.reinstateStore(principal, parseInput(STORE_PARAMS, request.params).storeId));

    routes.post('/v1/admin/stores/:storeId/enter', ADMIN, async ({ principal, request }) => {
      const entry = await admin.enterStore(principal, parseInput(STORE_PARAMS, request.params).storeId, parseInput(ENTER, request.body));
      return { id: entry.id, storeId: entry.storeId, token: entry.token, startedAt: entry.startedAt, expiresAt: entry.expiresAt };
    });
    routes.post('/v1/admin/stores/:storeId/leave', ADMIN, async ({ principal, request }) => {
      await admin.leaveStore(principal, parseInput(STORE_PARAMS, request.params).storeId);
    });
  };
}
