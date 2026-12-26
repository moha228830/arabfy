import { randomUUID } from 'node:crypto';
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { AppHttp } from '../../../kernel/providers/app-http.ts';
import { manifestProblems, type AppKind, type AppManifest } from '../domain/manifest.ts';
import type { AppVault, AppRuntime, AppsRepository, AppsTx, AuditWho, InstallRecord, KindAdapter } from './ports.ts';

export interface AppsDeps {
  readonly repository: AppsRepository;
  /** The apps of this program (src/apps). A manifest that is not acceptable stops the start. */
  readonly manifests: readonly AppManifest[];
  readonly kinds: readonly KindAdapter[];
  readonly vault: AppVault;
  /** The one door out of one app, for its own manifest. */
  readonly httpFor: (manifest: AppManifest) => AppHttp;
  /** The public address of the program's API, without a trailing slash: where a provider sends its notifications. */
  readonly publicApi: string;
  readonly clock?: Clock;
  readonly newId?: () => string;
}

export interface AppsContext {
  readonly repository: AppsRepository;
  readonly manifests: readonly AppManifest[];
  readonly vault: AppVault;
  readonly httpFor: (manifest: AppManifest) => AppHttp;
  readonly publicApi: string;
  readonly clock: Clock;
  readonly newId: () => string;
  manifest(appId: string): AppManifest | undefined;
  adapter(kind: AppKind): KindAdapter | undefined;
}

export function contextOf(deps: AppsDeps): AppsContext {
  const problems = deps.manifests.flatMap(manifestProblems);
  const ids = new Set<string>();
  for (const m of deps.manifests) {
    if (ids.has(m.id)) problems.push(`${m.id}: two apps with this id`);
    ids.add(m.id);
  }
  if (problems.length > 0) throw new Error(`the apps' manifests are not acceptable: ${problems.join('; ')}`);
  return {
    repository: deps.repository,
    manifests: deps.manifests,
    vault: deps.vault,
    httpFor: deps.httpFor,
    publicApi: deps.publicApi.replace(/\/+$/u, ''),
    clock: deps.clock ?? systemClock,
    newId: deps.newId ?? randomUUID,
    manifest: (appId) => deps.manifests.find((m) => m.id === appId),
    adapter: (kind) => deps.kinds.find((k) => k.kind === kind),
  };
}

export const whoOf = (actor: Actor): AuditWho => ({ kind: actor.kind, id: actor.id });

/** Checks the scope in the actor's own store, then runs `fn` in that store's transaction. */
export async function asActor<T>(ctx: AppsContext, actor: Actor | undefined, scope: Scope, fn: (tx: AppsTx, actor: Actor) => Promise<T>): Promise<T> {
  const checked = requireScope(actor, actor?.storeId ?? '', scope);
  return ctx.repository.inStore(checked.storeId, (tx) => fn(tx, checked));
}

export function knownManifest(ctx: AppsContext, appId: string): AppManifest {
  const manifest = ctx.manifest(appId);
  if (manifest === undefined) throw new AppError('not_found', 'apps.not_found');
  return manifest;
}

export function adapterOf(ctx: AppsContext, manifest: AppManifest): KindAdapter {
  const adapter = ctx.adapter(manifest.kind);
  if (adapter === undefined) throw new AppError('internal', 'apps.no_adapter');
  return adapter;
}

/** What an app is given for one store: its settings and its keys opened from the vault, and its own door out. */
export async function runtimeOf(ctx: AppsContext, storeId: string, manifest: AppManifest, record: Pick<InstallRecord, 'settings' | 'secretHints'>): Promise<AppRuntime> {
  const secrets: Record<string, string> = {};
  for (const field of manifest.fields) {
    if (!field.secret || record.secretHints[field.key] === undefined) continue;
    const value = await ctx.vault.get(storeId, `app.${manifest.id}.${field.key}`);
    if (value !== undefined) secrets[field.key] = value;
  }
  return { storeId, appId: manifest.id, settings: record.settings, secrets, http: ctx.httpFor(manifest), now: () => ctx.clock.now(), notifyUrl: `${ctx.publicApi}/v1/apps/${storeId}/${manifest.id}/notify` };
}
