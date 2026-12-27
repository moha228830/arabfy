// The staff routes of the panel (spec 3, STF): the team with its open invitations, sending and revoking an invitation
// (the owner's alone, so each is declared with `write_staff`, the one scope no staff group holds), and the two a
// signed-in account calls with the token of the link it got: what the invitation is, and accepting it.
import { z } from 'zod';
import { secretAnswers } from '../../../kernel/http/idempotency.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { StaffService } from '../application/staff.ts';
import type { StoresService } from '../application/service.ts';

export type StaffApi = Pick<StaffService, 'team' | 'invite' | 'revokeInvite' | 'preview' | 'accept' | 'setSecurity'>;
export type RoleApi = Pick<StoresService, 'listRoles' | 'createRole' | 'updateRole' | 'deleteRole'>;

export interface StaffRoutesDeps {
  readonly staff: StaffApi;
  readonly roles: RoleApi;
}

const ROLE_IDS = z.array(z.string().max(64)).max(20);
const INVITE = z.strictObject({ email: z.string().max(254), groups: z.array(z.string().max(40)).max(20), roleIds: ROLE_IDS.optional() });
const ROLE = z.strictObject({ name: z.string().max(200), scopes: z.array(z.string().max(40)).max(40) });
const ROLE_PARAMS = z.object({ roleId: z.string().max(64) });
const SECURITY = z.strictObject({ requireMfa: z.boolean() });
const TOKEN = z.strictObject({ token: z.string().min(1).max(200) });
const INVITE_PARAMS = z.object({ inviteId: z.string().max(64) });

const OWNER = { kind: 'store', scope: 'write_staff', storeParam: 'storeId' } as const;

export function staffRoutes({ staff, roles }: StaffRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get('/v1/stores/:storeId/staff/team', OWNER, ({ actor }) => staff.team(actor));
    routes.post('/v1/stores/:storeId/staff/invites', OWNER, async ({ actor, request, reply }) => {
      const created = await staff.invite(actor, parseInput(INVITE, request.body));
      // The answer carries the invitation link once: never kept for an Idempotency-Key replay (spec 18.12).
      secretAnswers.add(reply);
      return reply.code(201).header('cache-control', 'no-store').send(created);
    });
    routes.delete('/v1/stores/:storeId/staff/invites/:inviteId', OWNER, async ({ actor, request }) => {
      await staff.revokeInvite(actor, parseInput(INVITE_PARAMS, request.params));
    });
    routes.put('/v1/stores/:storeId/staff/security', OWNER, ({ actor, request }) => staff.setSecurity(actor, parseInput(SECURITY, request.body)));
    routes.get('/v1/stores/:storeId/staff/roles', OWNER, ({ actor }) => roles.listRoles(actor));
    routes.post('/v1/stores/:storeId/staff/roles', OWNER, async ({ actor, request, reply }) => reply.code(201).send(await roles.createRole(actor, parseInput(ROLE, request.body))));
    routes.put('/v1/stores/:storeId/staff/roles/:roleId', OWNER, ({ actor, request }) => roles.updateRole(actor, { ...parseInput(ROLE, request.body), roleId: parseInput(ROLE_PARAMS, request.params).roleId }));
    routes.delete('/v1/stores/:storeId/staff/roles/:roleId', OWNER, async ({ actor, request }) => {
      await roles.deleteRole(actor, parseInput(ROLE_PARAMS, request.params));
    });
    routes.post('/v1/invites/preview', { kind: 'principal' }, ({ principal, request }) => staff.preview(principal, parseInput(TOKEN, request.body)));
    routes.post('/v1/invites/accept', { kind: 'principal' }, ({ principal, request }) => staff.accept(principal, parseInput(TOKEN, request.body)));
  };
}
