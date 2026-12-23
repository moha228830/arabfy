// `POST /api/sanono/:id/start` (spec 12.1, way 1): a store from a ready theme,
// no model involved. The order is the safety:
//   1. the theme and the whole form are checked first: a refusal has made nothing;
//   2. the same operation id from the same account is the same store: it is
//      answered, not made again;
//   3. the store is created, its profile written (names, WhatsApp), the logo kept
//      through the media module, the starter applied. A failure after the store exists closes it, so the
//      page's list never shows a store with no theme (closed stores are the
//      page's «archived» and are deleted by the worker after their 30 days);
//   4. the operation is recorded last. Two requests of one operation that race
//      each made a store: the second to record closes its own and answers the first.
import type { Actor, Principal } from '../../../kernel/actor.ts';
import { isAppError } from '../../../kernel/errors.ts';
import type { StoreSummary } from '../../stores/index.ts';
import * as words from '../domain/start-messages.ts';
import { through } from './failures.ts';
import { bodyOf } from './input.ts';
import { projectOf, type ProjectView } from './project-view.ts';
import { Refusal } from './refusal.ts';
import { parseStartForm, type StartForm } from './sanono-form.ts';
import type { StartContext } from './start-ports.ts';

async function theStore(ctx: StartContext, principal: Principal, storeId: string): Promise<StoreSummary | undefined> {
  return (await ctx.stores.listMyStores(principal)).find((store) => store.id === storeId);
}

/** Best effort: the store was never shown to anyone, and a failure to close it must not hide the real error. */
async function discard(ctx: StartContext, principal: Principal, storeId: string): Promise<void> {
  try {
    const actor = await ctx.stores.actorIn(principal, storeId);
    if (actor !== undefined) await ctx.stores.closeStore(actor);
  } catch {
    // The worker's sweep of stale pending stores is the backstop (spec 17).
  }
}

async function keepLogo(ctx: StartContext, actor: Actor, form: StartForm): Promise<string | undefined> {
  if (form.logo === undefined) return undefined;
  try {
    const stored = await ctx.media.upload(actor, actor.storeId, { bytes: form.logo.bytes, filename: form.logo.filename, contentType: form.logo.contentType });
    return stored.media.id;
  } catch (error) {
    // A picture the media rules refuse (a corrupt file that carries a PNG's first bytes) is the merchant's to fix.
    if (isAppError(error) && error.kind === 'invalid') throw new Refusal(400, words.LOGO_TYPE);
    throw error;
  }
}

/** What the page is told for each way the theme step can refuse. */
function refusalFor(reason: 'unknown_starter' | 'gate_failed' | 'draft_moved' | 'confirm_required'): Refusal {
  if (reason === 'unknown_starter') return new Refusal(404, words.THEME_NOT_FOUND);
  if (reason === 'confirm_required') return new Refusal(409, words.REPLACE_NEEDS_CONFIRM);
  return new Refusal(503, words.START_FAILED);
}

async function build(ctx: StartContext, principal: Principal, themeId: string, form: StartForm): Promise<StoreSummary> {
  const store = await through('project', () =>
    ctx.stores.createStore(principal, { name: form.storeName.ar, currency: form.currency, locale: form.defaultLanguage }), { name: form.storeName.ar });
  try {
    const actor = await ctx.stores.actorIn(principal, store.id);
    if (actor === undefined) throw new Refusal(503, words.START_FAILED);
    // What the storefront reads about the store itself: both names, the WhatsApp number and the logo (shop.logo).
    // The language and the currency went in with the store; the hours are a setting of the theme.
    const logoMediaId = await keepLogo(ctx, actor, form);
    await ctx.stores.updateProfile(actor, {
      nameAr: form.storeName.ar,
      ...(form.storeName.en === undefined ? {} : { nameEn: form.storeName.en }),
      whatsapp: form.whatsapp,
      ...(logoMediaId === undefined ? {} : { logoMediaId }),
    });
    const applied = await ctx.starters.applyStarter({
      storeId: store.id,
      starterId: themeId,
      actor: { kind: 'account', id: principal.id },
      confirmReplace: form.confirmReplace,
      choices: {
        storeName: form.storeName,
        ...(form.palette === undefined ? {} : { palette: form.palette }),
        fonts: form.fonts,
        defaultLanguage: form.defaultLanguage,
        whatsapp: form.whatsapp,
        ...(form.hours === undefined ? {} : { hours: form.hours }),
        ...(logoMediaId === undefined ? {} : { logoMediaId }),
      },
    });
    if (!applied.ok) throw refusalFor(applied.reason);
    return store;
  } catch (error) {
    await discard(ctx, principal, store.id);
    throw error;
  }
}

export async function startFromTheme(ctx: StartContext, principal: Principal, themeId: string, raw: unknown): Promise<{ project: ProjectView }> {
  if (!ctx.starters.list().some((theme) => theme.id === themeId)) throw new Refusal(404, words.THEME_NOT_FOUND);
  const form = parseStartForm(bodyOf(raw), ctx.fonts);

  const earlier = await ctx.operations.find(principal.id, form.operationId);
  if (earlier !== undefined) {
    const store = await theStore(ctx, principal, earlier);
    if (store === undefined) throw new Refusal(409, words.START_FAILED);
    return { project: projectOf(store, ctx.urls) };
  }

  const store = await build(ctx, principal, themeId, form);
  let standing: string;
  try {
    standing = await ctx.operations.claim(principal.id, form.operationId, store.id, ctx.clock.now());
  } catch (error) {
    await discard(ctx, principal, store.id);
    throw error;
  }
  if (standing === store.id) return { project: projectOf(store, ctx.urls) };
  await discard(ctx, principal, store.id);
  const winner = await theStore(ctx, principal, standing);
  if (winner === undefined) throw new Refusal(409, words.START_FAILED);
  return { project: projectOf(winner, ctx.urls) };
}
