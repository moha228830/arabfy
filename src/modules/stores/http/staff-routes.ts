// The staff routes of the panel (spec 3, STF): the team with its open invitations, sending and revoking an invitation
// (the owner's alone, so each is declared with `write_staff`, the one scope no staff group holds), and the two a
// signed-in account calls with the token of the link it got: what the invitation is, and accepting it.
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { StaffService } from '../application/staff.ts';

export type StaffApi = Pick<StaffService, 'team' | 'invite' | 'revokeInvite' | 'preview' | 'accept'>;

export interface StaffRoutesDeps {
  readonly staff: StaffApi;
}

const INVITE = z.strictObject({ email: z.string().max(254), groups: z.array(z.string().max(40)).max(20) });
const TOKEN = z.strictObject({ token: z.string().min(1).max(200) });
const INVITE_PARAMS = z.object({ inviteId: z.string().max(64) });

const OWNER = { kind: 'store', scope: 'write_staff', storeParam: 'storeId' } as const;

export function staffRoutes({ staff }: StaffRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get('/v1/stores/:storeId/staff/team', OWNER, ({ actor }) => staff.team(actor));
    routes.post('/v1/stores/:storeId/staff/invites', OWNER, async ({ actor, request, reply }) => {
      const created = await staff.invite(actor, parseInput(INVITE, request.body));
      return reply.code(201).send(created);
    });
    routes.delete('/v1/stores/:storeId/staff/invites/:inviteId', OWNER, async ({ actor, request }) => {
      await staff.revokeInvite(actor, parseInput(INVITE_PARAMS, request.params));
    });
    routes.post('/v1/invites/preview', { kind: 'principal' }, ({ principal, request }) => staff.preview(principal, parseInput(TOKEN, request.body)));
    routes.post('/v1/invites/accept', { kind: 'principal' }, ({ principal, request }) => staff.accept(principal, parseInput(TOKEN, request.body)));
  };
}
