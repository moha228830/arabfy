// The routes that finish the admin console (spec 13.5): the plan of a store, with the change of it, and the
// platform's metrics. Both are the admin cookie session's; the write carries the CSRF token the guard checks
// before the handler runs.
import { z } from 'zod';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { Admin } from '../application/service.ts';

export type AdminCompleteApi = Pick<Admin, 'storePlan' | 'changeStorePlan' | 'metrics'>;

const ADMIN = { kind: 'platform_admin', credential: 'admin_cookie' } as const;
const STORE_PARAMS = z.object({ storeId: z.string().max(64) });
const CHANGE = z.strictObject({ plan: z.string().max(40), reason: z.string().max(1000) });

export function adminCompleteRoutes({ admin }: { readonly admin: AdminCompleteApi }): RoutePlugin {
  return (routes) => {
    routes.get('/v1/admin/stores/:storeId/plan', ADMIN, ({ principal, request }) => admin.storePlan(principal, parseInput(STORE_PARAMS, request.params).storeId));
    routes.put('/v1/admin/stores/:storeId/plan', ADMIN, ({ principal, request }) =>
      admin.changeStorePlan(principal, parseInput(STORE_PARAMS, request.params).storeId, parseInput(CHANGE, request.body)),
    );
    routes.get('/v1/admin/metrics', ADMIN, ({ principal }) => admin.metrics(principal));
  };
}
