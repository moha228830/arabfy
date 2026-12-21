// The compatibility API (spec 13.3): the routes nobel's page calls, answered in
// the shapes it reads. Each group is declared with who may call it (public for
// the doors and the front door's lists, principal for the account and the
// projects). The module's index re-exports only types: the composition root
// imports this file for the plugin, the way it imports the storefront's.
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import type { CompatDeps } from '../application/deps.ts';
import type { StartDeps } from '../application/start-ports.ts';
import { accountRoutes } from './account-routes.ts';
import { authRoutes } from './auth-routes.ts';
import { clientErrorRoutes, emptyRoutes } from './empty-routes.ts';
import { projectRoutes } from './project-routes.ts';
import { studioRoutes } from './studio-routes.ts';
import { STREAM_TIMINGS, streamRoutes, type StreamTimings } from './stream-route.ts';
import { startRoutes } from './start-routes.ts';

export { merchantPage } from './page-routes.ts';
export { platformNotFound } from './not-found-page.ts';
export { starterPreviews } from './preview-routes.ts';
export { previewFrameSource } from '../application/page-policy.ts';
export { installAttachmentBody } from './studio-routes.ts';
export { STREAM_TIMINGS } from './stream-route.ts';
export type { StreamTimings } from './stream-route.ts';
export type { MerchantPageOptions } from './page-routes.ts';

/** `start` is what the three ways in besides «describe it» need; without it the page is answered with nothing for them. */
export function compatRoutes(deps: CompatDeps, timings: StreamTimings = STREAM_TIMINGS, start?: StartDeps): RoutePlugin {
  return (routes) => {
    authRoutes(routes, deps);
    accountRoutes(routes, deps);
    projectRoutes(routes, deps);
    studioRoutes(routes, deps);
    streamRoutes(routes, deps, timings);
    emptyRoutes(routes, start !== undefined);
    if (start === undefined) clientErrorRoutes(routes);
    else startRoutes(routes, { ...deps, ...start });
  };
}
