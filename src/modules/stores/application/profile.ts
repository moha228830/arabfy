// What the owner changes about the store itself: its name, its star, its link
// (spec 13.2). The owner alone; nobody else, staff and platform admin included.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { parseStoreName, type StoreSummary } from '../domain/store.ts';
import { audit, requireOwner, summaryFor, theStore, type StoresContext } from './context.ts';
import { subdomainProblem } from './create-store.ts';

export async function renameStore(ctx: StoresContext, actor: Actor, input: { readonly name: string }): Promise<StoreSummary> {
  const owner = requireOwner(actor);
  const name = parseStoreName(input.name);
  if (name === undefined) throw new AppError('invalid', 'store.name_invalid');
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    await theStore(tx);
    await tx.rename(name);
    await audit(ctx, tx, owner, { action: 'store.renamed', entityType: 'store', entityId: owner.storeId }, ctx.clock.now());
    return summaryFor(await theStore(tx), owner);
  });
}

export async function starStore(ctx: StoresContext, actor: Actor, input: { readonly starred: boolean }): Promise<StoreSummary> {
  const owner = requireOwner(actor);
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    await theStore(tx);
    await tx.setStarred(input.starred);
    await audit(ctx, tx, owner, { action: 'store.starred', entityType: 'store', entityId: owner.storeId, details: { starred: String(input.starred) } }, ctx.clock.now());
    return summaryFor(await theStore(tx), owner);
  });
}

export async function changeSubdomain(ctx: StoresContext, actor: Actor, input: { readonly subdomain: string }): Promise<StoreSummary> {
  const owner = requireOwner(actor);
  const problem = subdomainProblem(input.subdomain);
  if (problem !== undefined) throw problem;
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    const store = await theStore(tx);
    // The same name is not a change: no clash with itself, no audit line.
    if (store.subdomain === input.subdomain) return summaryFor(store, owner);
    const at = ctx.clock.now();
    await tx.changeSubdomain(input.subdomain, at);
    await audit(ctx, tx, owner, { action: 'store.subdomain_changed', entityType: 'store', entityId: owner.storeId }, at);
    return summaryFor(await theStore(tx), owner);
  });
}
