// The general settings of the store (spec 13.4): what the settings screen reads, and the one save that writes the
// names, the descriptions, the languages and the logo. The right is the settings group's (`write_settings`), which
// the owner holds; the currency is not here, because it is fixed when the store is made.
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { parseLocales, parseStoreName, STORE_DESCRIPTION_MAX, STORE_NAME_MAX, type StoreProfile } from '../domain/store.ts';
import { audit, theStore, type StoresContext } from './context.ts';
import type { ProfileSave } from './ports.ts';

export { STORE_LOCALES, type StoreProfile } from '../domain/store.ts';

export interface SaveProfileInput {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly locales: readonly string[];
  readonly primaryLocale: string;
  readonly logoMediaId: string | null;
}

export async function getProfile(ctx: StoresContext, actor: Actor | undefined): Promise<StoreProfile> {
  if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
  const who = requireScope(actor, actor.storeId, 'read_settings');
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const store = await theStore(tx);
    const profile = await tx.profile();
    if (profile === undefined) throw new AppError('not_found', 'store.not_found');
    return { ...profile, subdomain: store.subdomain, status: store.status };
  });
}

/** A name of up to 80 characters, or empty; the length is counted in code points like the database does. */
function name(raw: string): string {
  const typed = raw.trim();
  if (typed === '') return '';
  const clean = parseStoreName(typed);
  if (clean === undefined || Array.from(clean).length > STORE_NAME_MAX) throw new AppError('invalid', 'store.name_invalid');
  return clean;
}

function description(raw: string): string {
  const typed = raw.trim();
  if (Array.from(typed).length > STORE_DESCRIPTION_MAX) throw new AppError('invalid', 'store.description_invalid');
  return typed;
}

function parseSave(input: SaveProfileInput): ProfileSave {
  const nameAr = name(input.nameAr);
  const nameEn = name(input.nameEn);
  if (nameAr === '' && nameEn === '') throw new AppError('invalid', 'store.name_invalid');
  const locales = parseLocales(input.locales);
  const primaryLocale = locales?.find((l) => l === input.primaryLocale);
  if (locales === undefined || primaryLocale === undefined) throw new AppError('invalid', 'store.locale_invalid');
  return { nameAr, nameEn, descriptionAr: description(input.descriptionAr), descriptionEn: description(input.descriptionEn), locales, primaryLocale, logoMediaId: input.logoMediaId };
}

export async function saveProfile(ctx: StoresContext, actor: Actor | undefined, input: SaveProfileInput): Promise<void> {
  if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
  const who = requireScope(actor, actor.storeId, 'write_settings');
  const save = parseSave(input);
  await ctx.repository.inStore(who.storeId, async (tx) => {
    await theStore(tx);
    const at = ctx.clock.now();
    // The name of the project list is the one in the store's main language (or the other when that one is empty);
    // renaming first, because it derives both profile names from the one name, and the save then states them.
    const listed = (save.primaryLocale === 'ar' ? save.nameAr : save.nameEn) || save.nameAr || save.nameEn;
    await tx.rename(listed);
    if (!(await tx.saveProfile(save, at))) throw new AppError('invalid', 'store.logo_invalid');
    await audit(ctx, tx, who, { action: 'store.profile_changed', entityType: 'store', entityId: who.storeId }, at);
  });
}
