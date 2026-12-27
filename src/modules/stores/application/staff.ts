// Staff invitations by e-mail (spec 3, STF): the owner names an address and permission groups; the person gets a link
// with a random token, of which only the SHA-256 is kept. The invitation is spent once, can be revoked, and lapses
// after a week. The plan's staff limit counts members and open invitations together and is judged here, inside the
// store's transaction under the lock every staff insertion takes, so the server is the authority and a burst of
// invitations cannot pass it. Accepting needs a signed-in account whose address is the invited one.
import { createHash } from 'node:crypto';
import { requirePrincipal, type Actor, type Principal } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import { parseGroups } from '../domain/groups.ts';
import {
  INVITE_TOKEN_PREFIX,
  INVITE_TTL_MS,
  parseInviteEmail,
  type InviteCreated,
  type InvitePreview,
  type InviteView,
  type Team,
} from '../domain/invite.ts';
import { audit, requireOwner, theStore } from './context.ts';
import { readRoleIds } from './roles.ts';
import type { AccountMfaStatus } from './role-ports.ts';
import type { AccountDirectory, InviteLinks, InviteMailer, InviteRepository, InviteRow, InviteTransaction } from './invite-ports.ts';

export interface StaffDeps {
  readonly repository: InviteRepository;
  readonly directory: AccountDirectory;
  readonly mailer: InviteMailer;
  readonly links: InviteLinks;
  /** Who has two-step sign-in on; without it nobody does (spec 18.13). */
  readonly accountMfa?: AccountMfaStatus;
  readonly clock?: Clock;
  readonly random?: (size: number) => Uint8Array;
  readonly newId?: () => string;
}

export interface StaffService {
  /** The owner's: members with their addresses, open invitations, and the plan's limit. */
  team(actor: Actor | undefined): Promise<Team>;
  invite(actor: Actor | undefined, input: { readonly email: string; readonly groups: readonly string[]; readonly roleIds?: readonly string[] | undefined }): Promise<InviteCreated>;
  /** The owner's: whether every member of this store must have two-step sign-in (spec 18.13). */
  setSecurity(actor: Actor | undefined, input: { readonly requireMfa: boolean }): Promise<{ readonly requireMfa: boolean }>;
  revokeInvite(actor: Actor | undefined, input: { readonly inviteId: string }): Promise<void>;
  /** Any signed-in account's: what the link in a mail is about. */
  preview(principal: Principal | undefined, input: { readonly token: string }): Promise<InvitePreview>;
  accept(principal: Principal | undefined, input: { readonly token: string }): Promise<{ readonly storeId: string; readonly groups: readonly string[] }>;
}

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function viewOf(row: InviteRow): InviteView {
  return { id: row.id, email: row.email, groups: row.groups, roleIds: row.roleIds, createdAt: row.createdAt, expiresAt: row.expiresAt };
}

/** An invitation that can no longer be used says why, in its own words. */
function assertOpen(row: InviteRow, at: Date): void {
  if (row.acceptedAt !== undefined) throw new AppError('conflict', 'staff.invite_used');
  if (row.revokedAt !== undefined) throw new AppError('conflict', 'staff.invite_revoked');
  if (row.expiresAt.getTime() <= at.getTime()) throw new AppError('conflict', 'staff.invite_expired');
}

async function emailsOf(directory: AccountDirectory, ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
  return ids.length === 0 ? new Map() : directory.emailsOf(ids);
}

export function createStaffService(deps: StaffDeps): StaffService {
  const clock = deps.clock ?? systemClock;
  const random = deps.random ?? ((size: number) => crypto.getRandomValues(new Uint8Array(size)));
  const ids = deps.newId ?? newId;
  const ctx = { newId: ids };
  const mfa = deps.accountMfa ?? { enabledAmong: () => Promise.resolve(new Set<string>()) };
  const { repository, directory } = deps;

  /** The invitation behind a token, in the store it belongs to. */
  async function withToken<T>(token: string, work: (tx: InviteTransaction, row: InviteRow, hash: string, storeId: string) => Promise<T>): Promise<T> {
    const hash = hashOf(token.trim());
    const storeId = await repository.storeOfToken(hash);
    if (storeId === undefined) throw new AppError('not_found', 'staff.invite_unknown');
    return repository.inStore(storeId, async (tx) => {
      const row = await tx.inviteByHash(hash);
      if (row === undefined) throw new AppError('not_found', 'staff.invite_unknown');
      return work(tx, row, hash, storeId);
    });
  }

  return {
    async team(actor) {
      const owner = requireOwner(actor);
      const { members, open, limit, roles, requireMfa } = await repository.inStore(owner.storeId, async (tx) => {
        await theStore(tx);
        return { members: await tx.members(), open: await tx.openInvites(clock.now()), limit: await tx.staffLimit(), roles: await tx.roles(), requireMfa: await tx.requiresMfa() };
      });
      const emails = await emailsOf(directory, members.map((m) => m.accountId));
      const enrolled = await mfa.enabledAmong(members.map((m) => m.accountId));
      return {
        members: members.map((m) => ({ accountId: m.accountId, email: emails.get(m.accountId), role: m.role, groups: m.groups, roleIds: m.roleIds, mfa: enrolled.has(m.accountId), createdAt: m.createdAt })),
        invites: open.map(viewOf),
        used: members.filter((m) => m.role === 'staff').length + open.length,
        limit,
        roles: roles.map((r) => ({ id: r.id, name: r.name })),
        requireMfa,
      };
    },

    async setSecurity(actor, input) {
      const owner = requireOwner(actor);
      // Asked for before the store's transaction: identity opens its own.
      if (input.requireMfa && !(await mfa.enabledAmong([owner.id])).has(owner.id)) throw new AppError('conflict', 'store.mfa_enable_first');
      const at = clock.now();
      await repository.inStore(owner.storeId, async (tx) => {
        await theStore(tx);
        await tx.setRequiresMfa(input.requireMfa, at);
        await audit(ctx, tx, owner, { action: input.requireMfa ? 'security.mfa_required' : 'security.mfa_optional', entityType: 'store', entityId: owner.storeId }, at);
      });
      return { requireMfa: input.requireMfa };
    },

    async invite(actor, input) {
      const owner = requireOwner(actor);
      const email = parseInviteEmail(input.email);
      if (email === undefined) throw new AppError('invalid', 'staff.email_invalid');
      const groups = parseGroups(input.groups);
      if (groups === undefined) throw new AppError('invalid', 'store.group_unknown');
      const token = `${INVITE_TOKEN_PREFIX}${Buffer.from(random(32)).toString('base64url')}`;
      const at = clock.now();
      const expiresAt = new Date(at.getTime() + INVITE_TTL_MS);
      const inviteId = ids();

      // The addresses come from the identity module, which opens a transaction of its own: it is asked before the
      // store's transaction, never inside it. A member who joins in between is still refused at acceptance.
      const before = await repository.inStore(owner.storeId, (tx) => tx.members());
      const emails = await emailsOf(directory, before.map((m) => m.accountId));
      if (before.some((m) => emails.get(m.accountId)?.toLowerCase() === email)) throw new AppError('conflict', 'staff.already_member');

      const { storeName, roleIds: kept } = await repository.inStore(owner.storeId, async (tx) => {
        const store = await theStore(tx);
        await tx.lockStaff();
        const members = await tx.members();
        const open = await tx.openInvites(at);
        if (open.some((row) => row.email === email)) throw new AppError('conflict', 'staff.invite_open');
        const limit = await tx.staffLimit();
        if (limit !== null && members.filter((m) => m.role === 'staff').length + open.length >= limit) {
          throw new AppError('limit', 'plan.staff_limit', { details: { limit } });
        }
        const roleIds = await readRoleIds(tx, input.roleIds ?? []);
        await tx.insertInvite({ id: inviteId, email, groups, roleIds, tokenHash: hashOf(token), invitedBy: owner.id, at, expiresAt });
        await audit(ctx, tx, owner, { action: 'invite.created', entityType: 'invite', entityId: inviteId, details: { groups: groups.join(',') } }, at);
        return { storeName: store.name, roleIds };
      });

      const link = deps.links.accept(token);
      // The mail leaves after the commit: a service that is down never undoes an invitation, the owner can copy the link.
      const mailed = await deps.mailer.send({ to: email, storeName, groups, link, expiresAt }).then(
        () => true,
        () => false,
      );
      return { id: inviteId, email, groups, roleIds: kept, createdAt: at, expiresAt, link, mailed };
    },

    async revokeInvite(actor, input) {
      const owner = requireOwner(actor);
      if (!UUID.test(input.inviteId)) throw new AppError('not_found', 'staff.invite_not_found');
      const at = clock.now();
      await repository.inStore(owner.storeId, async (tx) => {
        await theStore(tx);
        const row = await tx.inviteById(input.inviteId);
        if (row === undefined) throw new AppError('not_found', 'staff.invite_not_found');
        if (!(await tx.revokeInvite(row.id, at))) throw new AppError('conflict', 'staff.invite_not_open');
        await audit(ctx, tx, owner, { action: 'invite.revoked', entityType: 'invite', entityId: row.id }, at);
      });
    },

    async preview(principal, input) {
      requirePrincipal(principal);
      const at = clock.now();
      return withToken(input.token, async (tx, row) => {
        const store = await theStore(tx);
        assertOpen(row, at);
        const roleNames = (await tx.roles()).filter((r) => row.roleIds.includes(r.id)).map((r) => r.name);
        return { storeName: store.name, email: row.email, groups: row.groups, roleNames, expiresAt: row.expiresAt };
      });
    },

    async accept(principal, input) {
      const who = requirePrincipal(principal);
      if (who.kind !== 'account') throw new AppError('forbidden', 'staff.account_only');
      const at = clock.now();
      const mine = (await emailsOf(directory, [who.id])).get(who.id)?.toLowerCase();
      return withToken(input.token, async (tx, row, _hash, storeId) => {
        await theStore(tx);
        assertOpen(row, at);
        if (mine !== row.email) throw new AppError('forbidden', 'staff.invite_email_mismatch');
        await tx.lockStaff();
        if ((await tx.member(who.id)) !== undefined) throw new AppError('conflict', 'store.member_exists');
        if (!(await tx.spendInvite(row.id, who.id, at))) throw new AppError('conflict', 'staff.invite_used');
        await tx.addStaff(who.id, row.groups, at);
        // A role deleted since the invitation was sent is no longer there to give.
        const stillThere = new Set((await tx.roles()).map((r) => r.id));
        await tx.setMemberRoles(who.id, row.roleIds.filter((id) => stillThere.has(id)));
        await audit(ctx, tx, { kind: 'account', id: who.id }, { action: 'invite.accepted', entityType: 'invite', entityId: row.id, details: { groups: row.groups.join(',') } }, at);
        return { storeId, groups: row.groups };
      });
    },
  };
}
