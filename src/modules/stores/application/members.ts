// Who works in the store (spec 3): the owner invites staff by account id with
// permission groups, changes the groups, removes them. The owner alone may.
// The owner cannot be removed or demoted: the database refuses it too.
import { AppError } from '../../../kernel/errors.ts';
import type { Actor } from '../../../kernel/actor.ts';
import { parseGroups } from '../domain/groups.ts';
import { parseUuid, type Member } from '../domain/store.ts';
import { audit, requireOwner, theStore, type StoresContext } from './context.ts';
import { readRoleIds } from './roles.ts';
import type { MemberRecord, StoreTransaction } from './ports.ts';

function toMember(record: MemberRecord): Member {
  return { accountId: record.accountId, role: record.role, groups: record.groups, roleIds: record.roleIds, createdAt: record.createdAt };
}

function readInput(accountId: string, groups?: readonly string[]) {
  const id = parseUuid(accountId);
  if (id === undefined) throw new AppError('invalid', 'store.account_invalid');
  if (groups === undefined) return { id, groups: [] as const };
  const parsed = parseGroups(groups);
  if (parsed === undefined) throw new AppError('invalid', 'store.group_unknown');
  return { id, groups: parsed };
}

/** The staff member to change: absent is not found, the owner is protected. */
async function staffOf(tx: StoreTransaction, accountId: string): Promise<MemberRecord> {
  const member = await tx.member(accountId);
  if (member === undefined) throw new AppError('not_found', 'store.member_not_found');
  if (member.role === 'owner') throw new AppError('conflict', 'store.owner_protected');
  return member;
}

export async function listMembers(ctx: StoresContext, actor: Actor): Promise<readonly Member[]> {
  const owner = requireOwner(actor);
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    await theStore(tx);
    return (await tx.members()).map(toMember);
  });
}

export async function inviteStaff(
  ctx: StoresContext,
  actor: Actor,
  input: { readonly accountId: string; readonly groups: readonly string[]; readonly roleIds?: readonly string[] | undefined },
): Promise<Member> {
  const owner = requireOwner(actor);
  const { id, groups } = readInput(input.accountId, input.groups);
  const at = ctx.clock.now();
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    await theStore(tx);
    if ((await tx.member(id)) !== undefined) throw new AppError('conflict', 'store.member_exists');
    await tx.lockStaff();
    const roleIds = await readRoleIds(tx, input.roleIds ?? []);
    await tx.addStaff(id, groups, at);
    await tx.setMemberRoles(id, roleIds);
    await audit(ctx, tx, owner, { action: 'member.invited', entityType: 'member', entityId: id, details: { groups: groups.join(',') } }, at);
    const added = await tx.member(id);
    if (added === undefined) throw new AppError('internal', 'store.member_vanished');
    return toMember(added);
  });
}

export async function changeGroups(
  ctx: StoresContext,
  actor: Actor,
  input: { readonly accountId: string; readonly groups: readonly string[]; readonly roleIds?: readonly string[] | undefined },
): Promise<Member> {
  const owner = requireOwner(actor);
  const { id, groups } = readInput(input.accountId, input.groups);
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    await theStore(tx);
    await staffOf(tx, id);
    // Absent roles leave the member's own roles as they are.
    if (input.roleIds !== undefined) {
      await tx.lockStaff();
      await tx.setMemberRoles(id, await readRoleIds(tx, input.roleIds));
    }
    await tx.setGroups(id, groups);
    await audit(ctx, tx, owner, { action: 'member.groups_changed', entityType: 'member', entityId: id, details: { groups: groups.join(',') } }, ctx.clock.now());
    const changed = await tx.member(id);
    if (changed === undefined) throw new AppError('internal', 'store.member_vanished');
    return toMember(changed);
  });
}

export async function removeMember(ctx: StoresContext, actor: Actor, input: { readonly accountId: string }): Promise<void> {
  const owner = requireOwner(actor);
  const { id } = readInput(input.accountId);
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    await theStore(tx);
    await staffOf(tx, id);
    await tx.removeMember(id);
    await audit(ctx, tx, owner, { action: 'member.removed', entityType: 'member', entityId: id }, ctx.clock.now());
  });
}
