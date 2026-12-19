// A store's life (spec 17, SEC-15). The table below is the whole truth: the
// use cases and the database trigger both check it, and a generated test walks
// every pair of states for every kind of caller.

export const STORE_STATUSES = ['pending_review', 'active', 'suspended', 'closed', 'deleted'] as const;
export type StoreStatus = (typeof STORE_STATUSES)[number];

/** Who may move a store: its owner, a platform admin, or the platform's own worker. */
export type LifecycleCaller = 'owner' | 'platform_admin' | 'worker';

export const LIFECYCLE_TRANSITIONS: Readonly<Record<StoreStatus, Partial<Record<StoreStatus, readonly LifecycleCaller[]>>>> = {
  // Before approval a store works for its owner in preview only.
  pending_review: { active: ['platform_admin'] },
  active: { suspended: ['platform_admin'], closed: ['owner'] },
  suspended: { active: ['platform_admin'], closed: ['owner'] },
  // Data stays 30 days, for export and to change one's mind.
  // A closed store reopens to the state it was closed FROM (reopenTarget), so a
  // suspension cannot be shed by closing and reopening; the trigger holds the same line.
  closed: { active: ['owner'], suspended: ['owner'], deleted: ['worker'] },
  // The subdomain stays reserved 90 days after deletion (spec 8).
  deleted: {},
};

export function canMoveStore(from: StoreStatus, to: StoreStatus, caller: LifecycleCaller): boolean {
  return LIFECYCLE_TRANSITIONS[from][to]?.includes(caller) ?? false;
}

/** Days a closed store waits before the worker deletes it. */
export const CLOSED_RETENTION_DAYS = 30;
/** Days a deleted store's subdomain stays reserved. */
export const SUBDOMAIN_RESERVED_DAYS = 90;

/** Who may see a store's public storefront (SEC-11): only an active store. */
export function isPubliclyVisible(status: StoreStatus): boolean {
  return status === 'active';
}

/** The states a store can be closed from: the only two the table lets the owner close. */
export type ClosedFrom = 'active' | 'suspended';

/**
 * Where a closed store reopens: the state it was closed from. A store closed
 * before the origin was recorded was closed from active.
 */
export function reopenTarget(closedFrom: ClosedFrom | undefined): ClosedFrom {
  return closedFrom ?? 'active';
}
