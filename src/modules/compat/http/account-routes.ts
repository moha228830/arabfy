// /api/me, /api/account/email*, and the stream ticket the live stream asks for
// instead of putting the session token in its address (spec 8, IDN-8).
import type { RouteScope } from '../../../kernel/http/routes.ts';
import * as account from '../application/account.ts';
import type { CompatDeps } from '../application/deps.ts';
import { bearerOf } from '../application/input.ts';
import { Refusal } from '../application/refusal.ts';
import { answering } from './refusals.ts';

export function accountRoutes(routes: RouteScope, deps: CompatDeps): void {
  routes.get('/api/me', { kind: 'principal' }, ({ reply, principal }) => answering(reply, () => account.me(deps, principal)));
  routes.get('/api/account/email', { kind: 'principal' }, ({ reply, principal }) =>
    answering(reply, () => account.emailView(deps, principal)),
  );
  routes.post('/api/account/email/start', { kind: 'principal' }, ({ request, reply, principal }) =>
    answering(reply, () => account.startEmail(deps, principal, request.body)),
  );
  routes.post('/api/account/email/verify', { kind: 'principal' }, ({ request, reply, principal }) =>
    answering(reply, () => account.verifyEmail(deps, principal, request.body)),
  );
  routes.post('/api/stream-ticket', { kind: 'principal' }, ({ request, reply }) =>
    answering(reply, async () => {
      const token = bearerOf(request.headers.authorization);
      // The route is only reached with a valid bearer token, so this is a guard, not a branch.
      if (token === undefined) throw new Refusal(401, 'انتهت الجلسة');
      const ticket = await deps.identity.issueStreamTicket(token);
      return { ticket: ticket.ticket, expiresAt: ticket.expiresAt.getTime() };
    }),
  );
}
