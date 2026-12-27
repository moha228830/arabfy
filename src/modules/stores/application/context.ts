// What every stores use case shares: the repository, the clock, and where ids
// and randomness come from. All can be replaced in a test.
import { randomBytes } from 'node:crypto';
import { requirePrincipal, type Actor, type Principal } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import { toSummary } from './summary.ts';
import type { AccountMfaStatus } from './role-ports.ts';
import type { AccountEmailStatus, AuditEntry, StoreRecord, StoreRepository, StoreTransaction } from './ports.ts';
import type { StoreSummary } from '../domain/store.ts';

export interface StoresDeps {
  readonly repository: StoreRepository;
  /** Filled from identity by the composition root. Required: without it nothing could be approved safely. */
  readonly accountEmail: AccountEmailStatus;
  /** Filled from identity. Without it nobody counts as having two-step sign-in, so a store that requires it lets nobody in (spec 18.13). */
  readonly accountMfa?: AccountMfaStatus;
  readonly clock?: Clock;
  readonly random?: (size: number) => Uint8Array;
  readonly newId?: () => string;
}

export interface StoresContext {
  readonly repository: StoreRepository;
  readonly accountEmail: AccountEmailStatus;
  readonly accountMfa: AccountMfaStatus;
  readonly clock: Clock;
  readonly random: (size: number) => Uint8Array;
  readonly newId: () => string;
}

export function contextOf(deps: StoresDeps): StoresContext {
  return {
    repository: deps.repository,
    accountEmail: deps.accountEmail,
    accountMfa: deps.accountMfa ?? { enabledAmong: () => Promise.resolve(new Set<string>()) },
    clock: deps.clock ?? systemClock,
    random: deps.random ?? randomBytes,
    newId: deps.newId ?? newId,
  };
}

/** The store-level door of the owner's own use cases (rename, members, close...). */
export function requireOwner(actor: Actor | undefined): Actor {
  if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
  if (actor.kind !== 'owner') throw new AppError('forbidden', 'store.owner_only');
  return actor;
}

export function requirePlatformAdmin(actor: Actor | undefined): Actor {
  if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
  if (actor.kind !== 'platform_admin') throw new AppError('forbidden', 'store.admin_only');
  return actor;
}

export function principalOf(principal: Principal | undefined): Principal {
  return requirePrincipal(principal);
}

export async function theStore(tx: Pick<StoreTransaction, 'store'>): Promise<StoreRecord> {
  const store = await tx.store();
  // A deleted store is gone as far as its people are concerned.
  if (store === undefined || store.status === 'deleted') throw new AppError('not_found', 'store.not_found');
  return store;
}

export async function audit(
  ctx: Pick<StoresContext, 'newId'>,
  tx: Pick<StoreTransaction, 'audit'>,
  who: { readonly kind: string; readonly id: string | undefined },
  entry: Pick<AuditEntry, 'action' | 'entityType' | 'entityId'> & { readonly details?: Readonly<Record<string, string>> | undefined },
  at: Date,
): Promise<void> {
  await tx.audit({
    id: ctx.newId(),
    actorKind: who.kind,
    actorId: who.id,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    details: { actorKind: who.kind, ...entry.details },
    at,
  });
}

/** The store as the caller sees it: what the caller is in it is the actor's kind. */
export function summaryFor(store: StoreRecord, actor: Actor): StoreSummary {
  const role = actor.kind === 'owner' ? 'owner' : actor.kind === 'staff' ? 'staff' : 'platform_admin';
  return toSummary(store, role, actor.scopes);
}
