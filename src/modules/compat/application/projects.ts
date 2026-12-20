// /api/projects: the page's project list and what its menus do to one. A project
// is a store; «delete» closes it (its owner can open it again for 30 days, spec 17).
import type { Actor, Principal } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { validateSubdomain } from '../../../kernel/http/subdomain.ts';
import { storeOrigin } from '../../../kernel/http/urls.ts';
import * as words from '../domain/messages.ts';
import type { CompatDeps } from './deps.ts';
import { refusalOf, through } from './failures.ts';
import { bodyOf, idOf, stringField, trimmedField } from './input.ts';
import { tierOf } from './points.ts';
import { projectOf, type ProjectView } from './project-view.ts';
import { Refusal } from './refusal.ts';

const DEFAULT_CURRENCY = 'SAR';

export interface SlugAnswer {
  readonly available: boolean;
  readonly slug?: string;
  readonly mine?: true;
  readonly reason?: string;
  readonly message?: string;
  readonly url?: string;
}

/** The actor the principal is in this store, or the one answer nobel gives for «no such project» and «not yours». */
async function actorFor(deps: CompatDeps, principal: Principal, rawId: string): Promise<Actor> {
  const id = idOf(rawId);
  const actor = id === undefined ? undefined : await deps.stores.actorIn(principal, id);
  if (actor === undefined) throw new Refusal(404, words.PROJECT_NOT_FOUND);
  return actor;
}

export async function listProjects(deps: CompatDeps, principal: Principal): Promise<{ projects: ProjectView[] }> {
  const stores = await deps.stores.listMyStores(principal);
  const studio = deps.studio;
  if (studio === undefined) return { projects: stores.map((store) => projectOf(store, deps.urls)) };
  const picked = await studio.tierChoices.many(stores.map((store) => store.id));
  return { projects: stores.map((store) => ({ ...projectOf(store, deps.urls), tierId: tierOf(studio, picked.get(store.id)) })) };
}

function languageOf(body: Record<string, unknown>): string | undefined {
  const intake = body['intake'];
  if (typeof intake !== 'object' || intake === null) return undefined;
  const language: unknown = Reflect.get(intake, 'language');
  return language === 'ar' || language === 'en' ? language : undefined;
}

export async function createProject(deps: CompatDeps, principal: Principal, raw: unknown): Promise<{ project: ProjectView }> {
  const body = bodyOf(raw);
  const name = trimmedField(body, 'name');
  if (name === '') throw new Refusal(400, words.NAME_EMPTY);
  const language = languageOf(body);
  const store = await through(
    'project',
    () =>
      deps.stores.createStore(principal, {
        name,
        currency: deps.defaultCurrency ?? DEFAULT_CURRENCY,
        ...(language === undefined ? {} : { locale: language }),
      }),
    { name },
  );
  return { project: projectOf(store, deps.urls) };
}

export async function openProject(deps: CompatDeps, principal: Principal, rawId: string): Promise<{ project: ProjectView }> {
  await actorFor(deps, principal, rawId);
  const stores = await deps.stores.listMyStores(principal);
  const found = stores.find((store) => store.id === idOf(rawId));
  if (found === undefined) throw new Refusal(404, words.PROJECT_NOT_FOUND);
  const studio = deps.studio;
  const view = projectOf(found, deps.urls);
  return { project: studio === undefined ? view : { ...view, tierId: tierOf(studio, await studio.tierChoices.get(found.id)) } };
}

export async function renameProject(deps: CompatDeps, principal: Principal, rawId: string, raw: unknown): Promise<{ project: ProjectView }> {
  const actor = await actorFor(deps, principal, rawId);
  const name = trimmedField(bodyOf(raw), 'name');
  if (name === '') throw new Refusal(400, words.NAME_EMPTY);
  const store = await through('project', () => deps.stores.renameStore(actor, { name }), { name });
  return { project: projectOf(store, deps.urls) };
}

export async function starProject(deps: CompatDeps, principal: Principal, rawId: string, raw: unknown): Promise<{ project: ProjectView }> {
  const actor = await actorFor(deps, principal, rawId);
  const starred = bodyOf(raw)['starred'] === true;
  const store = await through('project', () => deps.stores.starStore(actor, { starred }));
  return { project: projectOf(store, deps.urls) };
}

export async function deleteProject(deps: CompatDeps, principal: Principal, rawId: string): Promise<{ deleted: true }> {
  const actor = await actorFor(deps, principal, rawId);
  await through('project', () => deps.stores.closeStore(actor));
  return { deleted: true };
}

/**
 * Whether a name could be the project's address. The stores module has no
 * question for «is it taken» that leaves no trace, so a well-formed name is
 * answered as free and the claim itself (`claimSlug`) is the authority, as it is
 * in nobel («advisory by nature»).
 */
export async function checkSlug(deps: CompatDeps, principal: Principal, rawId: string, asked: string | undefined): Promise<SlugAnswer> {
  const actor = await actorFor(deps, principal, rawId);
  const current = (await deps.stores.listMyStores(principal)).find((store) => store.id === actor.storeId);
  if (current === undefined) throw new Refusal(404, words.PROJECT_NOT_FOUND);
  const name = (asked ?? current.subdomain).trim().toLowerCase();
  if (name === '') return { available: false, reason: 'empty', message: words.SLUG_MISSING };
  if (name === current.subdomain) return { available: true, slug: name, mine: true, url: storeOrigin(deps.urls, name) };
  const check = validateSubdomain(name);
  if (!check.ok) {
    const refusal = refusalOf(new AppError('invalid', `store.subdomain_${check.reason}`), 'project', { slug: name });
    return { available: false, reason: check.reason, message: refusal?.message ?? words.SLUG_CHARSET };
  }
  return { available: true, slug: name, url: storeOrigin(deps.urls, name) };
}

export async function claimSlug(
  deps: CompatDeps,
  principal: Principal,
  rawId: string,
  raw: unknown,
): Promise<{ project: ProjectView; liveUrl: string }> {
  const actor = await actorFor(deps, principal, rawId);
  const asked = stringField(bodyOf(raw), 'name');
  if (asked === undefined) throw new Refusal(400, words.SLUG_MISSING);
  const subdomain = asked.trim().toLowerCase();
  const store = await through('project', () => deps.stores.changeSubdomain(actor, { subdomain }), { slug: subdomain });
  return { project: projectOf(store, deps.urls), liveUrl: storeOrigin(deps.urls, store.subdomain) };
}
