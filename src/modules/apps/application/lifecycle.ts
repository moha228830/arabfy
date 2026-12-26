// The merchant's steps on an app (spec 18.4, APP-2): list, install, save the settings and keys, enable (the provider checks
// the keys), pause, resume, remove. Each step is checked against the life of the app, written to the activity log in the
// transaction that moves it, and never returns or logs a key. A call to the provider is never made inside a transaction.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { canReconfigure, stateAfter, takesNewWork, type AppState, type AppStep } from '../domain/lifecycle.ts';
import { secretName, servesCurrency, type AppManifest, type Words } from '../domain/manifest.ts';
import { hintOf, missingFields, splitInput } from '../domain/settings.ts';
import { adapterOf, asActor, knownManifest, runtimeOf, whoOf, type AppsContext } from './context.ts';
import type { AppRuntime, AppsTx, InstallRecord } from './ports.ts';

export interface FieldView {
  readonly key: string;
  readonly label: Words;
  readonly help: Words | null;
  readonly secret: boolean;
  readonly required: boolean;
  readonly maxLength: number;
  /** A plain setting's value; null for a key, which is never shown. */
  readonly value: string | null;
  /** For a key: whether one is kept. */
  readonly isSet: boolean;
  /** For a key: its last four characters when it is long enough to show them, else null. */
  readonly hint: string | null;
}

export interface AppView {
  readonly id: string;
  readonly kind: string;
  readonly name: Words;
  readonly description: Words;
  readonly countries: readonly string[];
  readonly currencies: readonly string[];
  /** `not_installed`, or the state of the install. */
  readonly state: AppState | 'not_installed';
  /** The plan lets this store install it (a removed or never installed app). */
  readonly installable: boolean;
  readonly fields: readonly FieldView[];
  /** What the merchant pastes into the provider's dashboard so it can tell us what happened. */
  readonly notifyUrl: string;
  readonly events: readonly string[];
}

export interface AppsList {
  readonly apps: readonly AppView[];
}

function viewOf(ctx: AppsContext, storeId: string, manifest: AppManifest, record: InstallRecord | undefined, installable: boolean): AppView {
  const live = record !== undefined && record.state !== 'removed';
  return {
    id: manifest.id,
    kind: manifest.kind,
    name: manifest.name,
    description: manifest.description,
    countries: manifest.countries,
    currencies: manifest.currencies,
    state: live ? record.state : 'not_installed',
    installable,
    notifyUrl: `${ctx.publicApi}/v1/apps/${storeId}/${manifest.id}/notify`,
    events: manifest.events,
    fields: manifest.fields.filter((f) => f.managed !== true).map((f) => {
      const hint = live ? record.secretHints[f.key] : undefined;
      return {
        key: f.key,
        label: f.label,
        help: f.help ?? null,
        secret: f.secret,
        required: f.required,
        maxLength: f.maxLength,
        value: f.secret || !live ? null : (record.settings[f.key] ?? ''),
        isSet: f.secret && hint !== undefined,
        hint: f.secret && hint !== undefined && hint !== '' ? hint : null,
      };
    }),
  };
}

export function listApps(ctx: AppsContext, actor: Actor | undefined): Promise<AppsList> {
  return asActor(ctx, actor, 'read_settings', async (tx, who) => {
    const currency = await tx.currency();
    const { plan, kinds } = await tx.planKinds();
    const installs = await tx.installs();
    const apps = ctx.manifests
      .filter((m) => servesCurrency(m, currency) || installs.some((i) => i.appId === m.id && i.state !== 'removed'))
      .map((m) => viewOf(ctx, who.storeId, m, installs.find((i) => i.appId === m.id), kinds.includes(m.kind) && m.plans.includes(plan)));
    return { apps };
  });
}

export function getApp(ctx: AppsContext, actor: Actor | undefined, appId: string): Promise<AppView> {
  return asActor(ctx, actor, 'read_settings', async (tx, who) => {
    const manifest = knownManifest(ctx, appId);
    const { plan, kinds } = await tx.planKinds();
    return viewOf(ctx, who.storeId, manifest, (await tx.installs()).find((i) => i.appId === appId), kinds.includes(manifest.kind) && manifest.plans.includes(plan));
  });
}

async function mustLock(tx: AppsTx, appId: string): Promise<InstallRecord> {
  const record = await tx.lockInstall(appId);
  if (record === undefined || record.state === 'removed') throw new AppError('conflict', 'apps.not_installed');
  return record;
}

function refuseStep(step: AppStep, record: InstallRecord): never {
  throw new AppError('conflict', 'apps.step_not_allowed', { details: { step, state: record.state } });
}

export function installApp(ctx: AppsContext, actor: Actor | undefined, appId: string): Promise<AppView> {
  return asActor(ctx, actor, 'write_settings', async (tx, who) => {
    const manifest = knownManifest(ctx, appId);
    if (!servesCurrency(manifest, await tx.currency())) throw new AppError('invalid', 'apps.country_not_served');
    const { plan, kinds } = await tx.planKinds();
    // Checked now and never again: an app installed under a better plan keeps working after a downgrade (spec 18.4).
    if (!kinds.includes(manifest.kind) || !manifest.plans.includes(plan)) throw new AppError('limit', 'apps.plan_not_allowed');
    const existing = await tx.lockInstall(appId);
    if (existing !== undefined && existing.state !== 'removed') throw new AppError('conflict', 'apps.already_installed');
    const at = ctx.clock.now();
    const record: InstallRecord = {
      id: existing?.id ?? ctx.newId(),
      appId,
      kind: manifest.kind,
      method: manifest.method ?? null,
      state: 'installed',
      settings: {},
      secretHints: {},
      version: (existing?.version ?? 0) + 1,
      installedAt: at,
      updatedAt: at,
    };
    await tx.putInstall(record);
    await tx.audit(whoOf(who), { action: 'app.installed', entityId: record.id, details: { app: appId, kind: manifest.kind } }, at);
    return viewOf(ctx, who.storeId, manifest, record, true);
  });
}

export async function configureApp(ctx: AppsContext, actor: Actor | undefined, appId: string, given: Readonly<Record<string, string>>, managed = false): Promise<AppView> {
  const manifest = knownManifest(ctx, appId);
  const split = splitInput(manifest, given, managed);
  // The keys are sealed first: a row that says "a key is set" must never be there without the key.
  const hints: Record<string, string> = {};
  const cleared: string[] = [];
  const checkedActor = await asActor(ctx, actor, 'write_settings', (_tx, who) => Promise.resolve(who));
  for (const [key, value] of Object.entries(split.secrets)) {
    if (value === '') cleared.push(key);
    else {
      await ctx.vault.put(checkedActor.storeId, secretName(appId, key), value);
      hints[key] = hintOf(value);
    }
  }
  for (const key of cleared) await ctx.vault.remove(checkedActor.storeId, secretName(appId, key));
  return asActor(ctx, actor, 'write_settings', async (tx, who) => {
    const record = await mustLock(tx, appId);
    if (!canReconfigure(record.state)) refuseStep('configure', record);
    const at = ctx.clock.now();
    const settings = { ...record.settings, ...split.settings };
    const secretHints = { ...record.secretHints, ...hints };
    for (const key of cleared) delete (secretHints as Record<string, string>)[key];
    const keysSet = new Set(Object.keys(secretHints));
    const complete = missingFields(manifest, settings, keysSet).length === 0;
    // An enabled or paused app stays so when its settings change; one still being set up becomes configured once complete.
    const state: AppState = record.state === 'enabled' || record.state === 'paused' ? record.state : complete ? 'configured' : 'installed';
    await tx.saveInstall(appId, { state, settings, secretHints }, at);
    // The line names the fields that changed, never a value.
    await tx.audit(whoOf(who), { action: 'app.configured', entityId: record.id, details: { app: appId, fields: [...Object.keys(split.settings), ...Object.keys(split.secrets)].join(',') } }, at);
    return viewOf(ctx, who.storeId, manifest, { ...record, state, settings, secretHints }, true);
  });
}

/** The refusal is written to the activity log in a transaction of its own, then raised: a rolled-back refusal would leave no trace. */
async function refuseKeys(ctx: AppsContext, who: Actor, record: InstallRecord, reason: 'rejected' | 'unreachable'): Promise<never> {
  await ctx.repository.inStore(who.storeId, (tx) => tx.audit(whoOf(who), { action: 'app.enable_refused', entityId: record.id, details: { app: record.appId, reason } }, ctx.clock.now()));
  throw new AppError(reason === 'rejected' ? 'unprocessable' : 'unavailable', reason === 'rejected' ? 'apps.keys_rejected' : 'apps.provider_unreachable');
}

export async function enableApp(ctx: AppsContext, actor: Actor | undefined, appId: string): Promise<AppView> {
  const manifest = knownManifest(ctx, appId);
  const adapter = adapterOf(ctx, manifest);
  const { record, who } = await asActor(ctx, actor, 'write_settings', async (tx, w) => {
    const found = await mustLock(tx, appId);
    if (stateAfter('enable', found.state) === undefined) refuseStep('enable', found);
    const missing = missingFields(manifest, found.settings, new Set(Object.keys(found.secretHints)));
    if (missing.length > 0) throw new AppError('conflict', 'apps.fields_missing', { details: { fields: missing.join(',') } });
    if (manifest.method !== undefined && (await tx.installs()).some((i) => i.appId !== appId && i.method === manifest.method && (i.state === 'enabled' || i.state === 'paused'))) {
      throw new AppError('conflict', 'apps.method_taken');
    }
    return { record: found, who: w };
  });
  // Outside any transaction: the provider is asked whether it takes these keys.
  const outcome = await adapter.verify(manifest, await runtimeOf(ctx, who.storeId, manifest, record));
  if (!outcome.ok) return refuseKeys(ctx, who, record, outcome.reason);
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const current = await mustLock(tx, appId);
    if (stateAfter('enable', current.state) === undefined) refuseStep('enable', current);
    const at = ctx.clock.now();
    await tx.saveInstall(appId, { state: 'enabled' }, at);
    if (manifest.method !== undefined) await tx.switchOnMethod(manifest.method, at);
    await tx.audit(whoOf(who), { action: 'app.enabled', entityId: record.id, details: { app: appId } }, at);
    return viewOf(ctx, who.storeId, manifest, { ...current, state: 'enabled' }, true);
  });
}

/** A paused app takes new work again. Its keys were checked when it was enabled; they are checked again only by enabling. */
export function resumeApp(ctx: AppsContext, actor: Actor | undefined, appId: string): Promise<AppView> {
  return asActor(ctx, actor, 'write_settings', async (tx, who) => {
    const manifest = knownManifest(ctx, appId);
    const record = await mustLock(tx, appId);
    if (stateAfter('resume', record.state) === undefined) refuseStep('resume', record);
    const at = ctx.clock.now();
    await tx.saveInstall(appId, { state: 'enabled' }, at);
    if (manifest.method !== undefined) await tx.switchOnMethod(manifest.method, at);
    await tx.audit(whoOf(who), { action: 'app.resumed', entityId: record.id, details: { app: appId } }, at);
    return viewOf(ctx, who.storeId, manifest, { ...record, state: 'enabled' }, true);
  });
}

export function pauseApp(ctx: AppsContext, actor: Actor | undefined, appId: string): Promise<AppView> {
  return asActor(ctx, actor, 'write_settings', async (tx, who) => {
    const manifest = knownManifest(ctx, appId);
    const record = await mustLock(tx, appId);
    if (stateAfter('pause', record.state) === undefined) refuseStep('pause', record);
    const at = ctx.clock.now();
    await tx.saveInstall(appId, { state: 'paused' }, at);
    await tx.audit(whoOf(who), { action: 'app.paused', entityId: record.id, details: { app: appId } }, at);
    return viewOf(ctx, who.storeId, manifest, { ...record, state: 'paused' }, true);
  });
}

export async function removeApp(ctx: AppsContext, actor: Actor | undefined, appId: string): Promise<AppView> {
  const manifest = knownManifest(ctx, appId);
  const adapter = adapterOf(ctx, manifest);
  const who = await asActor(ctx, actor, 'write_settings', async (tx, w) => {
    const record = await mustLock(tx, appId);
    if (stateAfter('remove', record.state) === undefined) refuseStep('remove', record);
    return w;
  });
  // A paused app takes no new work, so what is open can only shrink while this is asked.
  if (await adapter.hasOpenWork(who.storeId, manifest)) {
    const at = ctx.clock.now();
    await ctx.repository.inStore(who.storeId, (tx) => tx.audit(whoOf(who), { action: 'app.remove_refused', entityId: ctx.newId(), details: { app: appId, reason: 'open_work' } }, at));
    throw new AppError('conflict', 'apps.has_open_work');
  }
  for (const field of manifest.fields.filter((f) => f.secret)) await ctx.vault.remove(who.storeId, secretName(appId, field.key));
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const record = await mustLock(tx, appId);
    if (stateAfter('remove', record.state) === undefined) refuseStep('remove', record);
    const at = ctx.clock.now();
    await tx.saveInstall(appId, { state: 'removed', settings: {}, secretHints: {} }, at);
    await tx.audit(whoOf(who), { action: 'app.removed', entityId: record.id, details: { app: appId } }, at);
    return viewOf(ctx, who.storeId, manifest, { ...record, state: 'removed', settings: {}, secretHints: {} }, true);
  });
}

/** For payments: the enabled (or, to finish old work, paused) app of a store that takes a method, with what it is given to work. */
export async function resolveGateway(
  ctx: AppsContext,
  storeId: string,
  method: 'card',
  purpose: 'new' | 'settle',
): Promise<{ readonly manifest: AppManifest; readonly runtime: AppRuntime } | undefined> {
  const record = await ctx.repository.inStore(storeId, async (tx) => (await tx.installs()).find((i) => i.method === method && (purpose === 'new' ? takesNewWork(i.state) : i.state === 'enabled' || i.state === 'paused')));
  if (record === undefined) return undefined;
  const manifest = ctx.manifest(record.appId);
  if (manifest === undefined) return undefined;
  return { manifest, runtime: await runtimeOf(ctx, storeId, manifest, record) };
}

/** For a kind with several apps (shipping): the app of a store by its id, enabled for new work, or enabled or paused to finish what it started. */
export async function resolveApp(
  ctx: AppsContext,
  storeId: string,
  appId: string,
  purpose: 'new' | 'settle' | 'setup',
): Promise<{ readonly manifest: AppManifest; readonly runtime: AppRuntime } | undefined> {
  const manifest = ctx.manifest(appId);
  if (manifest === undefined) return undefined;
  // `setup`: an app still being set up (its own onboarding makes the keys the other steps need) is resolved in any live state.
  const record = await ctx.repository.inStore(storeId, async (tx) => (await tx.installs()).find((i) => i.appId === appId && (purpose === 'setup' ? i.state !== 'removed' : purpose === 'new' ? takesNewWork(i.state) : i.state === 'enabled' || i.state === 'paused')));
  return record === undefined ? undefined : { manifest, runtime: await runtimeOf(ctx, storeId, manifest, record) };
}
