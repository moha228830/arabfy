// The staff calls of the panel (spec 3): the team and its open invitations, sending and revoking an invitation,
// regrouping and removing a member, and what the person with a link does: look at the invitation, accept it.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const Groups = z.array(z.string());

const Member = z.object({ accountId: z.string(), email: z.string().optional(), role: z.enum(['owner', 'staff']), groups: Groups, createdAt: z.string() });
const Invite = z.object({ id: z.string(), email: z.string(), groups: Groups, createdAt: z.string(), expiresAt: z.string() });

export const Team = z.object({ members: z.array(Member), invites: z.array(Invite), used: z.number().int().nonnegative(), limit: z.number().int().nonnegative().nullable() });
export type Team = z.infer<typeof Team>;
export type TeamMember = z.infer<typeof Member>;
export type TeamInvite = z.infer<typeof Invite>;

export const InviteCreated = Invite.extend({ link: z.string(), mailed: z.boolean() });
export type InviteCreated = z.infer<typeof InviteCreated>;

export const InvitePreview = z.object({ storeName: z.string(), email: z.string(), groups: Groups, expiresAt: z.string() });
export type InvitePreview = z.infer<typeof InvitePreview>;

const Accepted = z.object({ storeId: z.string(), groups: Groups });
export type Accepted = z.infer<typeof Accepted>;

const e = encodeURIComponent;
const store = (storeId: string): string => `/v1/stores/${e(storeId)}`;

export function createStaffApi(http: Http) {
  return {
    staff: {
      team: (storeId: string) => http.json('GET', `${store(storeId)}/staff/team`, { schema: Team }),
      invite: (storeId: string, body: { readonly email: string; readonly groups: readonly string[] }) => http.json('POST', `${store(storeId)}/staff/invites`, { body, schema: InviteCreated }),
      revoke: (storeId: string, inviteId: string) => http.empty('DELETE', `${store(storeId)}/staff/invites/${e(inviteId)}`),
      setGroups: (storeId: string, accountId: string, groups: readonly string[]) => http.json('PUT', `${store(storeId)}/members/${e(accountId)}`, { body: { groups }, schema: z.object({ groups: Groups }) }),
      remove: (storeId: string, accountId: string) => http.empty('DELETE', `${store(storeId)}/members/${e(accountId)}`),
      preview: (token: string) => http.json('POST', '/v1/invites/preview', { body: { token }, schema: InvitePreview }),
      accept: (token: string) => http.json('POST', '/v1/invites/accept', { body: { token }, schema: Accepted }),
    },
  };
}
