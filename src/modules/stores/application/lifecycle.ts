// The life of a store (spec 17, SEC-15). Every move goes through the table in
// domain/lifecycle.ts here and through the same table in the database trigger,
// which has the last word. The kind of caller is part of the table: the owner
// closes and reopens, a platform admin approves and suspends, the worker deletes.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import {
  canMoveStore,
  CLOSED_RETENTION_DAYS,
  reopenTarget,
  type LifecycleCaller,
  type StoreStatus,
} from '../domain/lifecycle.ts';
import type { StoreSummary } from '../domain/store.ts';
import { audit, requireOwner, requirePlatformAdmin, summaryFor, theStore, type StoresContext } from './context.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
export const REASON_MAX = 500;

interface Move {
  /** When set, the only state this move starts from (approve and unsuspend both end in active). */
  readonly from?: StoreStatus;
  readonly to: StoreStatus;
  readonly caller: LifecycleCaller;
  readonly action: string;
  readonly details?: Readonly<Record<string, string>>;
}

async function moveStore(ctx: StoresContext, actor: Actor, move: Move): Promise<StoreSummary> {
  const at = ctx.clock.now();
  return ctx.repository.inStore(actor.storeId, async (tx) => {
    const store = await theStore(tx);
    if ((move.from !== undefined && store.status !== move.from) || !canMoveStore(store.status, move.to, move.caller)) {
      throw new AppError('conflict', 'store.transition_invalid', { details: { from: store.status, to: move.to } });
    }
    if (store.status === 'closed' && move.to === 'active') {
      const closedAt = store.closedAt?.getTime() ?? 0;
      if (at.getTime() >= closedAt + CLOSED_RETENTION_DAYS * DAY_MS) throw new AppError('conflict', 'store.retention_over');
    }
    await tx.move(move.to, move.caller, at);
    await audit(ctx, tx, actor, { action: move.action, entityType: 'store', entityId: actor.storeId, details: move.details }, at);
    return summaryFor(await theStore(tx), actor);
  });
}

/** The owner closes the store; its data stays 30 days (export, and a change of mind). */
export async function closeStore(ctx: StoresContext, actor: Actor): Promise<StoreSummary> {
  return moveStore(ctx, requireOwner(actor), { to: 'closed', caller: 'owner', action: 'store.closed' });
}

/**
 * The owner reopens a closed store, within the 30 days, to the state it was
 * closed from: a store closed while suspended comes back suspended, and only a
 * platform admin lifts that. The state is read first, in its own transaction,
 * because the move names its target; the database trigger checks the target
 * against the row again, so a change between the two is refused, not obeyed.
 */
export async function reopenStore(ctx: StoresContext, actor: Actor): Promise<StoreSummary> {
  const owner = requireOwner(actor);
  const closedFrom = await ctx.repository.inStore(owner.storeId, async (tx) => (await theStore(tx)).closedFrom);
  return moveStore(ctx, owner, { from: 'closed', to: reopenTarget(closedFrom), caller: 'owner', action: 'store.reopened', details: { to: reopenTarget(closedFrom) } });
}

/**
 * The owner pauses a store that is shown to visitors, or resumes it. It is not a move of the life cycle: the store
 * stays active, nothing is scheduled for deletion, and resuming brings it back as it was. Only an active store pauses;
 * a store that is waiting, suspended or closed is not shown anyway.
 */
async function setPaused(ctx: StoresContext, actor: Actor, paused: boolean): Promise<StoreSummary> {
  const owner = requireOwner(actor);
  const at = ctx.clock.now();
  return ctx.repository.inStore(owner.storeId, async (tx) => {
    const store = await theStore(tx);
    if (paused && store.status !== 'active') throw new AppError('conflict', 'store.transition_invalid', { details: { from: store.status, to: 'paused' } });
    if (paused && store.pausedAt !== undefined) throw new AppError('conflict', 'store.already_paused');
    if (!paused && store.pausedAt === undefined) throw new AppError('conflict', 'store.not_paused');
    await tx.setPaused(paused, at);
    await audit(ctx, tx, owner, { action: paused ? 'store.paused' : 'store.resumed', entityType: 'store', entityId: owner.storeId }, at);
    return summaryFor(await theStore(tx), owner);
  });
}

export const pauseStore = (ctx: StoresContext, actor: Actor): Promise<StoreSummary> => setPaused(ctx, actor, true);
export const resumeStore = (ctx: StoresContext, actor: Actor): Promise<StoreSummary> => setPaused(ctx, actor, false);

/**
 * A platform admin lets a store appear to the public (it was pending review),
 * and only once its owner has confirmed the e-mail (spec 8). The question goes
 * to the identity module through a port, so it is asked before the store's own
 * transaction opens (a transaction of one store cannot call into another's).
 * A store in any other state is not asked about: the state is what is wrong.
 */
export async function approveStore(ctx: StoresContext, actor: Actor): Promise<StoreSummary> {
  const admin = requirePlatformAdmin(actor);
  const waiting = await ctx.repository.inStore(admin.storeId, async (tx) => {
    const store = await theStore(tx);
    return store.status === 'pending_review' ? { ownerAccountId: store.ownerAccountId } : undefined;
  });
  if (waiting !== undefined) {
    const confirmed = waiting.ownerAccountId !== undefined && (await ctx.accountEmail.emailConfirmed(waiting.ownerAccountId));
    if (!confirmed) throw new AppError('conflict', 'store.owner_email_unconfirmed');
  }
  return moveStore(ctx, admin, { from: 'pending_review', to: 'active', caller: 'platform_admin', action: 'store.approved' });
}

export async function suspendStore(ctx: StoresContext, actor: Actor, input: { readonly reason: string }): Promise<StoreSummary> {
  const admin = requirePlatformAdmin(actor);
  const reason = input.reason.trim();
  if (reason === '' || Array.from(reason).length > REASON_MAX) throw new AppError('invalid', 'store.reason_invalid');
  return moveStore(ctx, admin, { to: 'suspended', caller: 'platform_admin', action: 'store.suspended', details: { reason } });
}

export async function unsuspendStore(ctx: StoresContext, actor: Actor): Promise<StoreSummary> {
  return moveStore(ctx, requirePlatformAdmin(actor), { from: 'suspended', to: 'active', caller: 'platform_admin', action: 'store.unsuspended' });
}

/**
 * The worker's job: delete every store closed 30 days ago or more. Lists across
 * stores, then deletes each in its own transaction; one that was reopened in the
 * meantime is skipped. Returns the ids deleted. (Erasing personal data and files
 * is the other modules' part, started by this move.)
 */
export async function deleteClosedStores(ctx: StoresContext, now: Date): Promise<readonly string[]> {
  const due = await ctx.repository.closedUpTo(new Date(now.getTime() - CLOSED_RETENTION_DAYS * DAY_MS));
  const deleted: string[] = [];
  for (const id of due) {
    try {
      await ctx.repository.inStore(id, async (tx) => {
        const store = await tx.store();
        if (store?.status !== 'closed') throw new AppError('conflict', 'store.transition_invalid');
        await tx.move('deleted', 'worker', now);
        await audit(ctx, tx, { kind: 'worker', id: undefined }, { action: 'store.deleted', entityType: 'store', entityId: id }, now);
      });
      deleted.push(id);
    } catch (error) {
      if (!(error instanceof AppError) || error.kind !== 'conflict') throw error;
    }
  }
  return deleted;
}
