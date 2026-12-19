// The compatibility API (spec 13.3): the routes nobel's page calls, answered in
// the shapes it reads. Each group is declared with who may call it (public for
// the doors and the front door's lists, principal for the account and the
// projects). The module's index re-exports only types: the composition root
// imports this file for the plugin, the way it imports the storefront's.
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import type { CompatDeps } from '../application/deps.ts';
import { accountRoutes } from './account-routes.ts';
import { authRoutes } from './auth-routes.ts';
import { clientErrorRoutes, emptyRoutes } from './empty-routes.ts';
import { projectRoutes } from './project-routes.ts';

export { merchantPage } from './page-routes.ts';
export type { MerchantPageOptions } from './page-routes.ts';

export function compatRoutes(deps: CompatDeps): RoutePlugin {
  return (routes) => {
    authRoutes(routes, deps);
    accountRoutes(routes, deps);
    projectRoutes(routes, deps);
    emptyRoutes(routes);
    clientErrorRoutes(routes);
  };
}
