// What the page asks for at load that Arabfy answers with «nothing here» (spec
// 13.3, UI-6). A 200 with the empty shape, never a 404: the page draws nothing
// for it, and the browser logs no failed request.
import type { RouteScope } from '../../../kernel/http/routes.ts';
import * as empty from '../application/empty-answers.ts';

const NO_CONTENT_ANSWER = undefined;

export function emptyRoutes(routes: RouteScope): void {
  // The front door asks before anybody has signed in.
  routes.get('/api/examples', { kind: 'public' }, () => empty.EXAMPLES_ANSWER);
  routes.get('/api/sanono', { kind: 'public' }, () => empty.SANONO_ANSWER);
  // No answer at all: pricing.js treats an answer it cannot read as «no prices» and leaves the section and the
  // currency pickers hidden. A well-formed empty answer would show the pickers with a single entry.
  routes.get('/api/pricing', { kind: 'public' }, () => NO_CONTENT_ANSWER);

  const signedIn = { kind: 'principal' } as const;
  routes.get('/api/stacks', signedIn, () => empty.STACKS_ANSWER);
  routes.get('/api/intake', signedIn, () => empty.INTAKE_ANSWER);
  routes.get('/api/plans', signedIn, () => empty.PLANS_ANSWER);
  routes.get('/api/points', signedIn, () => empty.POINTS_ANSWER);
  routes.get('/api/model-tiers', signedIn, () => empty.MODEL_TIERS_ANSWER);
  routes.get('/api/github', signedIn, () => empty.GITHUB_ANSWER);
  routes.get('/api/integrations', signedIn, () => empty.INTEGRATIONS_ANSWER);
  routes.get('/api/notifications/whatsapp', signedIn, () => empty.WHATSAPP_ANSWER);
  routes.get('/api/service-requests/mine', signedIn, () => empty.SERVICE_REQUESTS_MINE_ANSWER);
}

/** The page's own error reports (`window.onerror`): taken, logged with the request's trace id, never echoed. */
export function clientErrorRoutes(routes: RouteScope): void {
  routes.post('/api/errors/client', { kind: 'public' }, ({ request }) => {
    const body: unknown = request.body;
    const message: unknown = typeof body === 'object' && body !== null ? Reflect.get(body, 'message') : undefined;
    // The words of the error only, cut short: a stack or an address from the page may carry what the visitor typed.
    request.log.warn({ requestId: request.id, pageError: typeof message === 'string' ? message.slice(0, 200) : '' }, 'page.error');
    return undefined;
  });
}
