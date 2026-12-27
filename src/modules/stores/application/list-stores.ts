// The "projects" list of the page (spec 13.2): every store the account belongs
// to, as owner or as staff.
import { OWNER_SCOPES, type Principal, type Scope } from '../../../kernel/actor.ts';
import { scopesOfStaff } from './actor-resolver.ts';
import type { StoreSummary } from '../domain/store.ts';
import { principalOf, type StoresContext } from './context.ts';
import { toSummary } from './summary.ts';

export async function listMyStores(ctx: StoresContext, principal: Principal): Promise<readonly StoreSummary[]> {
  const who = principalOf(principal);
  const listings = await ctx.repository.listForAccount(who.id);
  const locked = listings.some((l) => l.requiresMfa) && !(await ctx.accountMfa.enabledAmong([who.id])).has(who.id);
  return listings.map((l) => {
    const scopes: ReadonlySet<Scope> = l.role === 'owner' ? OWNER_SCOPES : scopesOfStaff(l.groups, l.roleScopes);
    if (locked && l.requiresMfa) return { ...toSummary(l, l.role, []), mfaRequired: true };
    return toSummary(l, l.role, scopes);
  });
}
