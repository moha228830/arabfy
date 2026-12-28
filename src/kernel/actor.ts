// Who is acting (spec 15.1, PLT-2 and PLT-3). Every use case takes an actor,
// and every audit line records its kind and id. The same scope vocabulary
// serves staff roles, AI job tokens and, later, installed apps: an outside app
// will use exactly what we use ourselves from day one.
//
// Two levels:
//  - A Principal is who signed in: a merchant account or a platform admin.
//    Account-level use cases (list my stores, create a store, change my
//    password) take a Principal.
//  - An Actor acts inside ONE store, with the scopes it holds there. Every
//    store-level use case takes an Actor. Kinds: owner, staff, ai_job, app,
//    api_key (a merchant's own program, spec 18.12), and platform_admin (acting on a store for support or moderation).

import { AppError } from './errors.ts';

export const RESOURCES = [
  'products', // products, variants, collections
  'inventory', // stock levels per location
  'content', // content types, entries, pages, form messages
  'themes', // theme versions, drafts, publishing
  'orders', // orders and their state
  'customers', // shoppers seen in orders, the block list
  'settings', // store settings, delivery zones, coupons, plan view
  'staff', // members and their scopes
  'studio', // build jobs: start, answer, stop
  'traffic', // visits, sources and the store funnel (spec 18.11)
  'marketing', // gift cards, loyalty, affiliates, reviews, campaigns, offers and the marketing apps (spec 18.14 to 18.16)
] as const;
/** Resources that are only read: the reports (spec 18.10), whose numbers are the store's money, and the activity log (spec 18.13). */
export const READ_ONLY_RESOURCES = ['reports', 'activity'] as const;
/** Resources that are only written: payment methods and connected apps (spec 18.13), read with the settings. */
export const WRITE_ONLY_RESOURCES = ['payments'] as const;
export type Resource = (typeof RESOURCES)[number];

export type Scope =
  | `read_${Resource}`
  | `write_${Resource}`
  | `read_${(typeof READ_ONLY_RESOURCES)[number]}`
  | `write_${(typeof WRITE_ONLY_RESOURCES)[number]}`;

export const SCOPES: readonly Scope[] = [
  ...RESOURCES.flatMap((r): Scope[] => [`read_${r}`, `write_${r}`]),
  ...READ_ONLY_RESOURCES.map((r): Scope => `read_${r}`),
  ...WRITE_ONLY_RESOURCES.map((r): Scope => `write_${r}`),
];

/** The owner's alone: no custom role may hold them (spec 18.13). Members, store closing, plan and keys; payment setup. */
export const UNASSIGNABLE_SCOPES: ReadonlySet<Scope> = new Set<Scope>(['read_staff', 'write_staff', 'write_payments']);
/** What a role a merchant defines may hold (and what any other grant given by a merchant should stay within). */
export const ASSIGNABLE_SCOPES: readonly Scope[] = SCOPES.filter((s) => !UNASSIGNABLE_SCOPES.has(s));

export function isScope(value: string): value is Scope {
  return (SCOPES as readonly string[]).includes(value);
}

/** A write scope always carries its read scope with it. */
export function withImpliedReads(scopes: Iterable<Scope>): ReadonlySet<Scope> {
  const all = new Set<Scope>();
  for (const s of scopes) {
    all.add(s);
    const read = s.replace('write_', 'read_');
    if (read !== s && isScope(read)) all.add(read);
  }
  return all;
}

/**
 * The staff permission groups the merchant ticks in the panel (spec 3). Each is
 * a fixed set of scopes from the one vocabulary above. `staff` (managing other
 * members) is the owner's alone and is in no group.
 */
export const STAFF_GROUPS = {
  catalog: ['write_products', 'write_inventory'],
  orders: ['write_orders', 'write_customers', 'read_products', 'read_inventory', 'read_traffic'],
  content: ['write_content'],
  theme: ['write_themes', 'write_studio', 'read_products', 'read_content'],
  settings: ['write_settings', 'write_payments'],
  reports: ['read_reports'],
  marketing: ['write_marketing', 'read_customers', 'read_orders', 'read_products'],
} as const satisfies Readonly<Record<string, readonly Scope[]>>;
export type StaffGroup = keyof typeof STAFF_GROUPS;
export const STAFF_GROUP_NAMES: readonly StaffGroup[] = ['catalog', 'orders', 'content', 'theme', 'settings', 'reports', 'marketing'];

export function scopesOfGroups(groups: Iterable<StaffGroup>): ReadonlySet<Scope> {
  const scopes: Scope[] = [];
  for (const g of groups) scopes.push(...STAFF_GROUPS[g]);
  return withImpliedReads(scopes);
}

/** The owner holds every scope in their store. */
export const OWNER_SCOPES: ReadonlySet<Scope> = new Set(SCOPES);

export const ACTOR_KINDS = ['owner', 'staff', 'ai_job', 'platform_admin', 'app', 'api_key'] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

export interface Principal {
  readonly kind: 'account' | 'platform_admin';
  /** The account id. */
  readonly id: string;
}

export interface Actor {
  readonly kind: ActorKind;
  /** Account id, job id, app installation id, or API key id, by kind. */
  readonly id: string;
  readonly storeId: string;
  readonly scopes: ReadonlySet<Scope>;
  /** For an ai_job: the account that asked for the job (its scopes bound the job's). */
  readonly onBehalfOf?: string;
}

/** The one guard every store-level use case calls first. */
export function requireScope(actor: Actor | undefined, storeId: string, scope: Scope): Actor {
  if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
  // Another store's data answers like absent data (spec 7.2): never "forbidden".
  if (actor.storeId !== storeId) throw new AppError('not_found', 'store.not_found');
  if (!actor.scopes.has(scope)) throw new AppError('forbidden', 'actor.scope_missing', { details: { scope } });
  return actor;
}

/** For account-level use cases. */
export function requirePrincipal(principal: Principal | undefined): Principal {
  if (principal === undefined) throw new AppError('unauthenticated', 'principal.missing');
  return principal;
}

/** What an audit line records about who acted (spec 15.1, PLT-2). */
export interface AuditActor {
  readonly actorKind: ActorKind | Principal['kind'];
  readonly actorId: string;
}

export function auditActorOf(who: Actor | Principal): AuditActor {
  return { actorKind: who.kind, actorId: who.id };
}

/**
 * Whom an AI job may stand in for (spec 12.5). A use case that lets the AI in says so by name;
 * every other use case refuses an `ai_job` actor, so a new use case is closed to the AI until someone opens it.
 */
export function refuseAi(actor: Actor): void {
  if (actor.kind === 'ai_job') throw new AppError('forbidden', 'actor.ai_not_allowed');
}

/** What the AI may change: a draft that this very job made. Everyone else's rows, and published ones, are not its to change. */
export function requireOwnDraft(actor: Actor, row: { readonly status?: string; readonly createdByJob?: string | undefined }): void {
  if (actor.kind !== 'ai_job') return;
  if (row.createdByJob !== actor.id || (row.status !== undefined && row.status !== 'draft')) throw new AppError('forbidden', 'actor.not_own_draft');
}

/** The job a row is marked with when this actor makes it: the AI's own job, or none for a person. */
export function markerOf(actor: Actor): string | undefined {
  return actor.kind === 'ai_job' ? actor.id : undefined;
}

/** What only a job may ask of its own rows (a clean-up of its drafts): the actor is that very job, not a person and not another job. */
export function requireOwnJob(actor: Actor, jobId: string): void {
  if (actor.kind !== 'ai_job' || actor.id !== jobId) throw new AppError('forbidden', 'actor.not_own_draft');
}
