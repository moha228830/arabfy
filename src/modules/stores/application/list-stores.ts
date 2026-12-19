// The "projects" list of the page (spec 13.2): every store the account belongs
// to, as owner or as staff.
import type { Principal } from '../../../kernel/actor.ts';
import type { StoreSummary } from '../domain/store.ts';
import { principalOf, type StoresContext } from './context.ts';
import { toSummary } from './summary.ts';

export async function listMyStores(ctx: StoresContext, principal: Principal): Promise<readonly StoreSummary[]> {
  const who = principalOf(principal);
  const listings = await ctx.repository.listForAccount(who.id);
  return listings.map((l) => toSummary(l, l.role));
}
