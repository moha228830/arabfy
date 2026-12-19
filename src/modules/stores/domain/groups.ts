// The permission groups a staff member holds (spec 3). The names and their
// scopes are the kernel's (STAFF_GROUPS); this only reads what the owner sent.
import { STAFF_GROUP_NAMES, type StaffGroup } from '../../../kernel/actor.ts';

/**
 * The groups once each, in the order of the groups table; undefined when any
 * name is not a group. An empty list is allowed: a member who holds nothing yet.
 */
export function parseGroups(raw: readonly string[]): readonly StaffGroup[] | undefined {
  const wanted = new Set<string>(raw);
  const known = STAFF_GROUP_NAMES.filter((g) => wanted.has(g));
  return known.length === wanted.size ? known : undefined;
}

export function toStaffGroups(raw: readonly string[]): readonly StaffGroup[] {
  const groups = parseGroups(raw);
  if (groups === undefined) throw new RangeError('a stored group is not one of the groups');
  return groups;
}
