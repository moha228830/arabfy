// The roles a merchant defines (spec 18.13): the owner alone lists, makes, changes and deletes them. A change reaches
// every member who holds the role on their next request, because the edge reads roles per request. A role somebody
// holds, or an open invitation names, cannot be deleted.
import type { Actor, Scope } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { MAX_ROLES, parseRoleName, parseRoleScopes, type Role } from '../domain/roles.ts';
import { parseUuid } from '../domain/store.ts';
import { audit, requireOwner, theStore, type StoresContext } from './context.ts';
import type { RoleStatements } from './role-ports.ts';
import type { StoreTransaction } from './ports.ts';

export interface RoleInput {
  readonly name: string;
  readonly scopes: readonly string[];
}

function parsed(input: RoleInput): { readonly name: string; readonly scopes: readonly Scope[] } {
  const name = parseRoleName(input.name);
  if (name === undefined) throw new AppError('invalid', 'store.role_name_invalid');
  const scopes = parseRoleScopes(input.scopes);
  if (scopes === undefined) throw new AppError('invalid', 'store.role_scopes_invalid');
  return { name, scopes };
}

function idOf(raw: string): string {
  const id = parseUuid(raw);
  if (id === undefined) throw new AppError('not_found', 'store.role_not_found');
  return id;
}

/** The ids a member or an invitation is given, once each, every one a role of this store. */
export async function readRoleIds(tx: Pick<RoleStatements, 'roles'>, raw: readonly string[]): Promise<readonly string[]> {
  if (raw.length === 0) return [];
  const known = new Set((await tx.roles()).map((r) => r.id));
  const ids = [...new Set(raw.map((r) => r.toLowerCase()))];
  if (ids.some((id) => !known.has(id))) throw new AppError('invalid', 'store.role_unknown');
  return ids;
}

export async function listRoles(ctx: StoresContext, actor: Actor): Promise<readonly Role[]> {
  const owner = requireOwner(actor);
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    await theStore(tx);
    return tx.roles();
  });
}

async function record(ctx: StoresContext, tx: Pick<StoreTransaction, 'audit'>, owner: Actor, line: { readonly action: string; readonly id: string; readonly scopes?: readonly Scope[] }): Promise<void> {
  const { action, id, scopes } = line;
  await audit(ctx, tx, owner, { action, entityType: 'role', entityId: id, ...(scopes === undefined ? {} : { details: { scopes: scopes.join(',') } }) }, ctx.clock.now());
}

export async function createRole(ctx: StoresContext, actor: Actor, input: RoleInput): Promise<Role> {
  const owner = requireOwner(actor);
  const { name, scopes } = parsed(input);
  const id = ctx.newId();
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    await theStore(tx);
    await tx.lockStaff();
    if ((await tx.roles()).length >= MAX_ROLES) throw new AppError('limit', 'store.role_limit', { details: { limit: MAX_ROLES } });
    const at = ctx.clock.now();
    await tx.insertRole({ id, name, scopes, at });
    await record(ctx, tx, owner, { action: 'role.created', id, scopes });
    return { id, name, scopes, createdAt: at };
  });
}

export async function updateRole(ctx: StoresContext, actor: Actor, input: RoleInput & { readonly roleId: string }): Promise<Role> {
  const owner = requireOwner(actor);
  const id = idOf(input.roleId);
  const { name, scopes } = parsed(input);
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    await theStore(tx);
    await tx.lockStaff();
    const existing = (await tx.roles()).find((r) => r.id === id);
    if (existing === undefined) throw new AppError('not_found', 'store.role_not_found');
    await tx.updateRole({ id, name, scopes, at: ctx.clock.now() });
    await record(ctx, tx, owner, { action: 'role.changed', id, scopes });
    return { id, name, scopes, createdAt: existing.createdAt };
  });
}

export async function deleteRole(ctx: StoresContext, actor: Actor, input: { readonly roleId: string }): Promise<void> {
  const owner = requireOwner(actor);
  const id = idOf(input.roleId);
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    await theStore(tx);
    await tx.lockStaff();
    if (!(await tx.roles()).some((r) => r.id === id)) throw new AppError('not_found', 'store.role_not_found');
    const used = await tx.roleUsage(id, ctx.clock.now());
    if (used.members > 0 || used.invites > 0) throw new AppError('conflict', 'store.role_in_use', { details: { members: used.members, invites: used.invites } });
    await tx.deleteRole(id);
    await record(ctx, tx, owner, { action: 'role.deleted', id: id });
  });
}
