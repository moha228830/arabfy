// The plan routes (spec 14, PLT-1). The merchant's: the plan of the store's owner and what the store used
// (`read_settings`, the scope the plan view belongs to). The platform admin's: the list of plans, and the
// change of an account's plan. The account is named in the body, not in the path.
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { PlansService } from '../application/service.ts';

export type PlansApi = Pick<PlansService, 'planOf' | 'listPlans' | 'changePlan'>;

export interface PlanRoutesDeps {
  readonly plans: PlansApi;
}

const CHANGE = z.strictObject({ accountId: z.string().max(64), plan: z.string().max(40) });

export function planRoutes({ plans }: PlanRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get('/v1/stores/:storeId/plan', { kind: 'store', scope: 'read_settings', storeParam: 'storeId' }, ({ actor }) => plans.planOf(actor));
    routes.get('/v1/admin/plans', { kind: 'platform_admin' }, ({ principal }) => plans.listPlans(principal));
    routes.put('/v1/admin/account-plan', { kind: 'platform_admin' }, ({ principal, request }) => plans.changePlan(principal, parseInput(CHANGE, request.body)));
  };
}
