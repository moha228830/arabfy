// The scope sets that each kind of actor holds in a store (spec 8, 15.1), written
// once so the resolver that builds an Actor, the permission table in
// docs/design/permissions.md and the generated tests (PLT-3, IDN-2) all read the
// same thing. The vocabulary and the staff groups live in actor.ts; this file
// only says who holds what.
import {
  OWNER_SCOPES,
  SCOPES,
  UNASSIGNABLE_SCOPES,
  STAFF_GROUP_NAMES,
  scopesOfGroups,
  withImpliedReads,
  type ActorKind,
  type Scope,
  type StaffGroup,
} from './actor.ts';

/**
 * What each scope of a build job (spec 12.5: theme, catalog, content) is in the
 * one vocabulary. A job holds a subset of its requester's scopes, so this is
 * the most a job can hold, never more.
 */
export const JOB_SCOPE_TRANSLATION = {
  theme: ['write_themes', 'read_products', 'read_content'],
  catalog: ['read_products', 'read_inventory'],
  content: ['read_content'],
} as const satisfies Readonly<Record<string, readonly Scope[]>>;

export type JobScopeName = keyof typeof JOB_SCOPE_TRANSLATION;

export function scopesOfJob(names: Iterable<JobScopeName>): ReadonlySet<Scope> {
  const scopes: Scope[] = [];
  for (const name of names) scopes.push(...JOB_SCOPE_TRANSLATION[name]);
  return withImpliedReads(scopes);
}

/** A platform admin in a store (support and review) reads everything and writes nothing there. */
export const PLATFORM_ADMIN_STORE_SCOPES: ReadonlySet<Scope> = new Set(SCOPES.filter((s) => s.startsWith('read_')));

/** An `app` holds nothing until a merchant installs it with chosen scopes (after the first version). */
export const APP_DEFAULT_SCOPES: ReadonlySet<Scope> = new Set();

/**
 * The scopes an API key may be given (spec 18.12): everything in the vocabulary except managing the team and the payment set-up
 * (the owner's alone, spec 18.13), the activity log (a person's screen, not a program's)
 * and the studio's build jobs. A key holds the subset its owner ticked; kernel/http/key-access.ts also closes whole areas to it.
 */
export const KEY_SCOPES: ReadonlySet<Scope> = new Set(SCOPES.filter((s) => !s.endsWith('_staff') && !s.endsWith('_studio') && !UNASSIGNABLE_SCOPES.has(s) && s !== 'read_activity'));

export interface PermissionColumn {
  /** `owner`, `staff:catalog`, `ai_job`, `platform_admin`, `app`. */
  readonly id: string;
  readonly kind: ActorKind;
  readonly group?: StaffGroup;
  readonly scopes: ReadonlySet<Scope>;
}

/** One column per actor kind, and one per staff group: the columns of the permission table. */
export const PERMISSION_COLUMNS: readonly PermissionColumn[] = [
  { id: 'owner', kind: 'owner', scopes: OWNER_SCOPES },
  ...STAFF_GROUP_NAMES.map((group): PermissionColumn => ({ id: `staff:${group}`, kind: 'staff', group, scopes: scopesOfGroups([group]) })),
  { id: 'ai_job', kind: 'ai_job', scopes: scopesOfJob(['theme', 'catalog', 'content']) },
  { id: 'platform_admin', kind: 'platform_admin', scopes: PLATFORM_ADMIN_STORE_SCOPES },
  { id: 'app', kind: 'app', scopes: APP_DEFAULT_SCOPES },
  { id: 'api_key', kind: 'api_key', scopes: KEY_SCOPES },
];
