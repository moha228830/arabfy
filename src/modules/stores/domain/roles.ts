// Roles a merchant defines (spec 18.13): a name and a set of scopes from the one
// vocabulary (actor.ts). Pure parsing; who may hold what is the kernel's.
import { ASSIGNABLE_SCOPES, withImpliedReads, type Scope } from '../../../kernel/actor.ts';

/** How many roles a store may define. */
export const MAX_ROLES = 20;
export const ROLE_NAME_MAX = 40;

export interface Role {
  readonly id: string;
  readonly name: string;
  readonly scopes: readonly Scope[];
  readonly createdAt: Date;
}

/** A name of 1 to 40 characters once trimmed (the database counts code points, so does this). */
export function parseRoleName(raw: string): string | undefined {
  const name = raw.trim();
  const length = Array.from(name).length;
  return length >= 1 && length <= ROLE_NAME_MAX ? name : undefined;
}

/**
 * The scopes of a role, with the read each write implies, in the vocabulary's order;
 * undefined when the list is empty or names anything a role may not hold.
 */
export function parseRoleScopes(raw: readonly string[]): readonly Scope[] | undefined {
  const wanted = new Set<string>(raw);
  const known = ASSIGNABLE_SCOPES.filter((s) => wanted.has(s));
  if (known.length === 0 || known.length !== wanted.size) return undefined;
  const all = withImpliedReads(known);
  return ASSIGNABLE_SCOPES.filter((s) => all.has(s));
}

/** The stored scopes read back: whatever is not in the assignable set grants nothing. */
export function grantedScopes(stored: readonly string[]): readonly Scope[] {
  const held = new Set<string>(stored);
  return ASSIGNABLE_SCOPES.filter((s) => held.has(s));
}
