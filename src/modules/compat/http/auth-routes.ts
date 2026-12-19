// /api/auth/*: public doors (register, login, recover, logout, providers) and the
// one signed-in door (a new recovery sheet).
import type { RouteScope } from '../../../kernel/http/routes.ts';
import { PROVIDERS_ANSWER } from '../application/empty-answers.ts';
import * as auth from '../application/auth.ts';
import type { CompatDeps } from '../application/deps.ts';
import { bearerOf } from '../application/input.ts';
import { answering } from './refusals.ts';

export function authRoutes(routes: RouteScope, deps: CompatDeps): void {
  routes.post('/api/auth/register', { kind: 'public' }, ({ request, reply }) =>
    answering(reply, () => auth.register(deps, request.body, request.ip)),
  );
  routes.post('/api/auth/login', { kind: 'public' }, ({ request, reply }) =>
    answering(reply, () => auth.login(deps, request.body, request.ip)),
  );
  routes.post('/api/auth/recover', { kind: 'public' }, ({ request, reply }) =>
    answering(reply, () => auth.recover(deps, request.body, request.ip)),
  );
  routes.post('/api/auth/logout', { kind: 'public' }, ({ request, reply }) =>
    answering(reply, () => auth.logout(deps, bearerOf(request.headers.authorization))),
  );
  routes.post('/api/auth/codes', { kind: 'principal' }, ({ request, reply, principal }) =>
    answering(reply, () => auth.reissueCodes(deps, principal, request.body, request.ip)),
  );
  // No Google door yet: the answer is the one that keeps its button hidden.
  routes.get('/api/auth/providers', { kind: 'public' }, () => PROVIDERS_ANSWER);
}
