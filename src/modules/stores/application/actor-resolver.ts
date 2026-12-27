// The StoreActorResolver (kernel/http/auth.ts): what a signed-in principal is in
// one store. Undefined, never an error, when it is nothing there (spec 7.2,
// TEN-9): the edge answers that as 404, so a store's existence is not revealed.
//
// Who holds which scope is written once, in kernel/permissions.ts
// (PERMISSION_COLUMNS), which also renders docs/design/permissions.md and feeds
// the generated tests. This file only says which column a principal is.
import { withImpliedReads, type Actor, type Principal, type Scope, type StaffGroup } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { PERMISSION_COLUMNS } from '../../../kernel/permissions.ts';
import { parseUuid } from '../domain/store.ts';
import type { StoresContext } from './context.ts';

function scopesOfColumn(id: string): ReadonlySet<Scope> {
  const column = PERMISSION_COLUMNS.find((c) => c.id === id);
  if (column === undefined) throw new Error(`kernel/permissions.ts has no column ${id}`);
  return column.scopes;
}

/** Staff hold the union of their built-in groups' columns and of their own roles' scopes (spec 18.13). */
export function scopesOfStaff(groups: readonly StaffGroup[], roleScopes: readonly Scope[]): ReadonlySet<Scope> {
  const scopes = new Set<Scope>(withImpliedReads(roleScopes));
  for (const group of groups) for (const scope of scopesOfColumn(`staff:${group}`)) scopes.add(scope);
  return scopes;
}

export async function actorIn(ctx: StoresContext, principal: Principal, storeId: string): Promise<Actor | undefined> {
  const id = parseUuid(storeId);
  if (id === undefined) return undefined;
  const access = await ctx.repository.accessOf(principal.id, id);
  if (access === undefined) return undefined;

  if (principal.kind === 'platform_admin') {
    return { kind: 'platform_admin', id: principal.id, storeId: id, scopes: scopesOfColumn('platform_admin') };
  }
  const membership = access.membership;
  // A deleted store is gone for its people; a closed one waits for its owner alone.
  if (membership === undefined || access.status === 'deleted') return undefined;
  if (membership.role !== 'owner' && access.status === 'closed') return undefined;
  // A member of a store that requires two-step sign-in, without it, is told exactly that and gets nothing else (spec 18.13).
  if (access.requiresMfa && !(await ctx.accountMfa.enabledAmong([principal.id])).has(principal.id)) throw new AppError('forbidden', 'store.mfa_required');
  if (membership.role === 'owner') return { kind: 'owner', id: principal.id, storeId: id, scopes: scopesOfColumn('owner') };
  return { kind: 'staff', id: principal.id, storeId: id, scopes: scopesOfStaff(membership.groups, membership.roleScopes) };
}
