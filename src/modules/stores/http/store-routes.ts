// The store routes of the panel (spec 13, PLT-1): the account's stores, a new
// store, and what the owner does to one: rename, star, change the subdomain,
// close, reopen, and manage the members.
//
// Who may call what. `GET` and `POST /v1/stores` are `principal` routes: they are
// about the signed-in account, not about one store. Every route with a `:storeId`
// is a `store` route, so a store that is not the caller's is 404 before the
// handler runs (TEN-4). Every one of them is the OWNER's alone in the use cases,
// so each is declared with `write_staff`, the one scope only the owner holds
// (no staff group has it, and a platform admin only reads): the permission table
// then says what the use case does. Approve and suspend are the admin host's.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { StoresService } from '../application/service.ts';

/** What the store routes use of the stores module. */
export type StoreApi = Pick<
  StoresService,
  | 'listMyStores'
  | 'createStore'
  | 'renameStore'
  | 'starStore'
  | 'changeSubdomain'
  | 'pauseStore'
  | 'resumeStore'
  | 'closeStore'
  | 'reopenStore'
  | 'listMembers'
  | 'inviteStaff'
  | 'changeGroups'
  | 'removeMember'
>;

export interface StoreRoutesDeps {
  readonly stores: StoreApi;
}

const TEXT = z.string().max(200);
const CREATE_STORE = z.strictObject({ name: TEXT, subdomain: TEXT.optional(), currency: z.string().max(8), locale: z.string().max(8).optional() });
const RENAME = z.strictObject({ name: TEXT });
const STAR = z.strictObject({ starred: z.boolean() });
const SUBDOMAIN = z.strictObject({ subdomain: TEXT });
const GROUPS = z.array(z.string().max(40)).max(20);
const ROLE_IDS = z.array(z.string().max(64)).max(20).optional();
const INVITE = z.strictObject({ accountId: z.string().max(64), groups: GROUPS, roleIds: ROLE_IDS });
const CHANGE_GROUPS = z.strictObject({ groups: GROUPS, roleIds: ROLE_IDS });
const MEMBER_PARAMS = z.object({ accountId: z.string().max(64) });

/** Owner-only, store-level: see the header. */
const OWNER = { kind: 'store', scope: 'write_staff', storeParam: 'storeId' } as const;

export function storeRoutes({ stores }: StoreRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get('/v1/stores', { kind: 'principal' }, ({ principal }) => stores.listMyStores(principal));

    routes.post('/v1/stores', { kind: 'principal' }, async ({ principal, request, reply }) => {
      const { subdomain, locale, ...rest } = parseInput(CREATE_STORE, request.body);
      const created = await stores.createStore(principal, { ...rest, ...(subdomain === undefined ? {} : { subdomain }), ...(locale === undefined ? {} : { locale }) });
      return reply.code(201).send(created);
    });

    routes.patch('/v1/stores/:storeId', OWNER, ({ actor, request }) => stores.renameStore(actor, parseInput(RENAME, request.body)));
    routes.put('/v1/stores/:storeId/starred', OWNER, ({ actor, request }) => stores.starStore(actor, parseInput(STAR, request.body)));
    routes.put('/v1/stores/:storeId/subdomain', OWNER, ({ actor, request }) => stores.changeSubdomain(actor, parseInput(SUBDOMAIN, request.body)));
    routes.post('/v1/stores/:storeId/pause', OWNER, ({ actor }) => stores.pauseStore(actor));
    routes.post('/v1/stores/:storeId/resume', OWNER, ({ actor }) => stores.resumeStore(actor));
    routes.post('/v1/stores/:storeId/close', OWNER, ({ actor }) => stores.closeStore(actor));
    routes.post('/v1/stores/:storeId/reopen', OWNER, ({ actor }) => stores.reopenStore(actor));

    routes.get('/v1/stores/:storeId/members', OWNER, ({ actor }) => stores.listMembers(actor));
    routes.post('/v1/stores/:storeId/members', OWNER, async ({ actor, request, reply }) => {
      const member = await stores.inviteStaff(actor, parseInput(INVITE, request.body));
      return reply.code(201).send(member);
    });
    routes.put('/v1/stores/:storeId/members/:accountId', OWNER, ({ actor, request }) => {
      const { accountId } = parseInput(MEMBER_PARAMS, request.params);
      return stores.changeGroups(actor, { accountId, ...parseInput(CHANGE_GROUPS, request.body) });
    });
    routes.delete('/v1/stores/:storeId/members/:accountId', OWNER, async ({ actor, request }) => {
      await stores.removeMember(actor, parseInput(MEMBER_PARAMS, request.params));
    });
  };
}
