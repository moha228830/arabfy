// The staff calls of the panel (spec 3): the team and its open invitations, sending and revoking an invitation,
// regrouping and removing a member, and what the person with a link does: look at the invitation, accept it.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const Groups = z.array(z.string());

const RoleIds = z.array(z.string()).default([]);
const Member = z.object({ accountId: z.string(), email: z.string().optional(), role: z.enum(['owner', 'staff']), groups: Groups, roleIds: RoleIds, mfa: z.boolean().optional(), createdAt: z.string() });
const Invite = z.object({ id: z.string(), email: z.string(), groups: Groups, roleIds: RoleIds, createdAt: z.string(), expiresAt: z.string() });
const RoleName = z.object({ id: z.string(), name: z.string() });
export const Role = RoleName.extend({ scopes: z.array(z.string()) });
export type Role = z.infer<typeof Role>;

export const Team = z.object({ members: z.array(Member), invites: z.array(Invite), used: z.number().int().nonnegative(), limit: z.number().int().nonnegative().nullable(), roles: z.array(RoleName).default([]), requireMfa: z.boolean().default(false) });
export type Team = z.infer<typeof Team>;
export type TeamMember = z.infer<typeof Member>;
export type TeamInvite = z.infer<typeof Invite>;

export const InviteCreated = Invite.extend({ link: z.string(), mailed: z.boolean() });
export type InviteCreated = z.infer<typeof InviteCreated>;

export const InvitePreview = z.object({ storeName: z.string(), email: z.string(), groups: Groups, roleNames: z.array(z.string()).default([]), expiresAt: z.string() });
export type InvitePreview = z.infer<typeof InvitePreview>;

const Accepted = z.object({ storeId: z.string(), groups: Groups });
export type Accepted = z.infer<typeof Accepted>;

const e = encodeURIComponent;
const store = (storeId: string): string => `/v1/stores/${e(storeId)}`;

export function createStaffApi(http: Http) {
  return {
    staff: {
      team: (storeId: string) => http.json('GET', `${store(storeId)}/staff/team`, { schema: Team }),
      invite: (storeId: string, body: { readonly email: string; readonly groups: readonly string[]; readonly roleIds?: readonly string[] }) => http.json('POST', `${store(storeId)}/staff/invites`, { body, schema: InviteCreated }),
      revoke: (storeId: string, inviteId: string) => http.empty('DELETE', `${store(storeId)}/staff/invites/${e(inviteId)}`),
      setGroups: (storeId: string, accountId: string, groups: readonly string[], roleIds?: readonly string[]) =>
        http.json('PUT', `${store(storeId)}/members/${e(accountId)}`, { body: { groups, ...(roleIds === undefined ? {} : { roleIds }) }, schema: z.object({ groups: Groups }) }),
      setSecurity: (storeId: string, requireMfa: boolean) => http.json('PUT', `${store(storeId)}/staff/security`, { body: { requireMfa }, schema: z.object({ requireMfa: z.boolean() }) }),
      roles: (storeId: string) => http.json('GET', `${store(storeId)}/staff/roles`, { schema: z.array(Role) }),
      createRole: (storeId: string, body: { readonly name: string; readonly scopes: readonly string[] }) => http.json('POST', `${store(storeId)}/staff/roles`, { body, schema: Role }),
      updateRole: (storeId: string, roleId: string, body: { readonly name: string; readonly scopes: readonly string[] }) => http.json('PUT', `${store(storeId)}/staff/roles/${e(roleId)}`, { body, schema: Role }),
      deleteRole: (storeId: string, roleId: string) => http.empty('DELETE', `${store(storeId)}/staff/roles/${e(roleId)}`),
      remove: (storeId: string, accountId: string) => http.empty('DELETE', `${store(storeId)}/members/${e(accountId)}`),
      preview: (token: string) => http.json('POST', '/v1/invites/preview', { body: { token }, schema: InvitePreview }),
      accept: (token: string) => http.json('POST', '/v1/invites/accept', { body: { token }, schema: Accepted }),
    },
  };
}
