// The merchant routes of the store's policies (spec 14): read the three, read one,
// fill one. Store routes under `settings`: another store's id is a 404 before the
// handler runs (TEN-4), and each use case checks its scope again.
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { StorePoliciesService } from '../application/service.ts';
import { STORE_POLICY_BODY_MAX, STORE_POLICY_KINDS } from '../application/kinds.ts';

export type StorePoliciesApi = Pick<StorePoliciesService, 'list' | 'get' | 'update'>;

export interface PolicyRoutesDeps {
  readonly policies: StorePoliciesApi;
}

const READ = { kind: 'store', scope: 'read_settings', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_settings', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/policies';

const KIND = z.object({ kind: z.enum(STORE_POLICY_KINDS) });
const BODY = z.strictObject({
  bodyAr: z.string().max(STORE_POLICY_BODY_MAX).optional(),
  bodyEn: z.string().max(STORE_POLICY_BODY_MAX).optional(),
});

export function policyRoutes({ policies }: PolicyRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(BASE, READ, ({ actor }) => policies.list(actor));
    routes.get(`${BASE}/:kind`, READ, ({ actor, request }) => policies.get(actor, parseInput(KIND, request.params).kind));
    routes.put(`${BASE}/:kind`, WRITE, ({ actor, request }) =>
      policies.update(actor, parseInput(KIND, request.params).kind, parseInput(BODY, request.body)),
    );
  };
}
