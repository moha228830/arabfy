// What the owner changes about the store itself: its name, its star, its link
// (spec 13.2). The owner alone; nobody else, staff and platform admin included.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { normalizePhoneFor } from '../../../kernel/phone.ts';
import { parseStoreName, STORE_NAME_MAX, type StoreSummary } from '../domain/store.ts';
import { audit, requireOwner, summaryFor, theStore, type StoresContext } from './context.ts';
import { subdomainProblem } from './create-store.ts';
import type { ProfilePatch } from './ports.ts';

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

export interface ProfileInput {
  readonly nameAr?: string | undefined;
  readonly nameEn?: string | undefined;
  readonly whatsapp?: string | undefined;
  /** A picture of this store (media id) to be its logo; the themes show it as shop.logo. */
  readonly logoMediaId?: string | undefined;
}

/** The English name may be empty (a store with an Arabic name only); when given it is within the length of any name. */
function optionalName(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const name = raw.trim();
  if (name === '') return '';
  const clean = parseStoreName(name);
  if (clean === undefined || Array.from(clean).length > STORE_NAME_MAX) throw new AppError('invalid', 'store.name_invalid');
  return clean;
}

/** The names the storefront shows in each language and the WhatsApp number it offers (spec 12.1). The owner alone. */
export async function updateProfile(ctx: StoresContext, actor: Actor, input: ProfileInput): Promise<void> {
  const owner = requireOwner(actor);
  const nameAr = optionalName(input.nameAr);
  if (nameAr === '') throw new AppError('invalid', 'store.name_invalid');
  const nameEn = optionalName(input.nameEn);
  await ctx.repository.inStore(owner.storeId, async (tx) => {
    const store = await theStore(tx);
    let whatsapp: string | undefined;
    if (input.whatsapp !== undefined) {
      const typed = input.whatsapp.trim();
      const number = typed === '' ? '' : normalizePhoneFor(typed, store.currency);
      if (number === null) throw new AppError('invalid', 'store.whatsapp_invalid');
      whatsapp = number;
    }
    const patch: ProfilePatch = {
      ...(nameAr === undefined ? {} : { nameAr }),
      ...(nameEn === undefined ? {} : { nameEn }),
      ...(whatsapp === undefined ? {} : { whatsapp }),
      ...(input.logoMediaId === undefined ? {} : { logoMediaId: input.logoMediaId }),
    };
    if (!(await tx.updateProfile(patch))) throw new AppError('invalid', 'store.logo_invalid');
    await audit(ctx, tx, owner, { action: 'store.profile_changed', entityType: 'store', entityId: owner.storeId }, ctx.clock.now());
  });
}
