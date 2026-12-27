// The account routes of the panel (spec 13, PLT-1): who am I, sign out, change
// the password, a new recovery sheet, and the e-mail confirmation. Every one is
// a `principal` route: a signed-in account, an ordinary account even when it
// holds the platform-admin flag (that Principal comes from the admin host only).
// Sign-in, sign-up and recovery are nobel's /api routes, in the compat module.
//
// Input passes a zod schema before a use case sees it. The caller's address for
// the attempt limits is Fastify's `request.ip`; `trustProxy` is off unless TRUST_PROXY names the proxies, so it is the
// socket's address until the deployment names its proxies (config item
// TRUST_PROXY, docs/design/panel-routes.md).
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../../kernel/errors.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import type { Identity } from '../application/service.ts';

/** What the account routes use of the identity module. */
export type AccountApi = Pick<
  Identity,
  'me' | 'logout' | 'changePassword' | 'regenerateRecoveryCodes' | 'emailConfirmationStatus' | 'requestEmailConfirmation' | 'confirmEmail' | 'mfaStatus' | 'startMfa' | 'confirmMfa' | 'disableMfa'
>;

export interface IdentityRoutesDeps {
  readonly identity: AccountApi;
}

// A password is bounded so a megabyte body is not hashed; the use case judges the rest.
const PASSWORD = z.string().min(1).max(1024);

const CHANGE_PASSWORD = z.strictObject({ currentPassword: PASSWORD, newPassword: PASSWORD });
const REGENERATE_CODES = z.strictObject({ password: PASSWORD });
const MFA_START = z.strictObject({ password: PASSWORD });
const MFA_CODE = z.string().max(64);
const MFA_CONFIRM = z.strictObject({ code: MFA_CODE });
const MFA_DISABLE = z.strictObject({ password: PASSWORD, code: MFA_CODE });
const VERIFY_EMAIL = z.strictObject({ code: z.string().max(32) });

/** The token the request signed in with: the session that makes the call. */
function sessionTokenOf(request: FastifyRequest): string {
  const match = /^Bearer\s+(\S+)$/iu.exec((request.headers.authorization ?? '').trim());
  // The auth step already accepted this request, so a token is there; this is only the type's proof.
  if (match?.[1] === undefined) throw new AppError('unauthenticated', 'auth.required');
  return match[1];
}

export function identityRoutes({ identity }: IdentityRoutesDeps): RoutePlugin {
  return (routes) => {
    routes.get('/v1/account', { kind: 'principal' }, ({ principal }) => identity.me(principal));

    routes.post('/v1/account/logout', { kind: 'principal' }, async ({ request }) => {
      await identity.logout(sessionTokenOf(request));
    });

    routes.post('/v1/account/password', { kind: 'principal' }, async ({ principal, request }) => {
      const body = parseInput(CHANGE_PASSWORD, request.body);
      await identity.changePassword(principal, { ...body, sessionToken: sessionTokenOf(request), ip: request.ip });
    });

    routes.post('/v1/account/recovery-codes', { kind: 'principal' }, ({ principal, request }) => {
      const body = parseInput(REGENERATE_CODES, request.body);
      return identity.regenerateRecoveryCodes(principal, { password: body.password, ip: request.ip });
    });

    routes.get('/v1/account/mfa', { kind: 'principal' }, ({ principal }) => identity.mfaStatus(principal));
    routes.post('/v1/account/mfa/start', { kind: 'principal' }, ({ principal, request }) => identity.startMfa(principal, { ...parseInput(MFA_START, request.body), ip: request.ip }));
    routes.post('/v1/account/mfa/confirm', { kind: 'principal' }, ({ principal, request }) => identity.confirmMfa(principal, { ...parseInput(MFA_CONFIRM, request.body), ip: request.ip }));
    routes.post('/v1/account/mfa/disable', { kind: 'principal' }, async ({ principal, request }) => {
      await identity.disableMfa(principal, { ...parseInput(MFA_DISABLE, request.body), ip: request.ip });
    });

    routes.get('/v1/account/email', { kind: 'principal' }, ({ principal }) => identity.emailConfirmationStatus(principal));

    routes.post('/v1/account/email/start', { kind: 'principal' }, async ({ principal }) => {
      await identity.requestEmailConfirmation(principal);
    });

    routes.post('/v1/account/email/verify', { kind: 'principal' }, async ({ principal, request }) => {
      await identity.confirmEmail(principal, parseInput(VERIFY_EMAIL, request.body));
    });
  };
}
