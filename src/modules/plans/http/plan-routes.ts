// The plan routes (spec 14, PLT-1). The merchant's: the plan of the store's owner and what the store used
// (`read_settings`, the scope the plan view belongs to). The platform admin's: the list of plans. An admin
// changes a plan from the store's page only (`PUT /v1/admin/stores/:storeId/plan`, admin module), which asks
// for a reason and writes the change to the store's log.
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { PlansService } from '../application/service.ts';

export type PlansApi = Pick<PlansService, 'planOf' | 'listPlans' | 'requestUpgrade'>;

export interface PlanRoutesDeps {
  readonly plans: PlansApi;
}

export function planRoutes({ plans }: PlanRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get('/v1/stores/:storeId/plan', { kind: 'store', scope: 'read_settings', storeParam: 'storeId' }, ({ actor }) => plans.planOf(actor));
    routes.get('/v1/admin/plans', { kind: 'platform_admin' }, ({ principal }) => plans.listPlans(principal));
    // The owner's alone: declared with `write_staff`, the one scope only the owner holds.
    routes.post('/v1/stores/:storeId/plan/upgrade-request', { kind: 'store', scope: 'write_staff', storeParam: 'storeId' }, async ({ actor, reply }) => reply.code(201).send(await plans.requestUpgrade(actor)));
  };
}
