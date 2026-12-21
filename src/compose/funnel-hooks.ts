// The funnel events (spec 18) that no outbox event announces and that have an obvious place in the
// composition root: a registration that succeeded (`signed_up`) and a revert that succeeded
// (`rollback_used`). Each wraps the module's own use case, writes ids and a time only, and never lets a
// failure of the write fail what the merchant did (it is logged by name).
//
// Not wired, because the program has no single place that knows them yet: `cart_started` (the cart is made
// inside checkout's own transaction), `ai_cost` (a usage entry is first pending, then settled, inside the
// studio's ledger; the cost is known only at the settling) and `merchant_active` (needs a definition of
// "active" from the owner). The funnel table already admits all three.
import type { Clock } from '../kernel/clock.ts';
import { newId } from '../kernel/ids.ts';
import type { CompatVersions } from '../modules/compat/index.ts';
import type { Identity } from '../modules/identity/index.ts';
import type { FunnelEvent, FunnelRecorder } from '../modules/metrics/index.ts';
import { logLine } from './log.ts';

async function recordQuietly(funnel: FunnelRecorder, event: FunnelEvent): Promise<void> {
  try {
    await funnel.record(event);
  } catch (error) {
    logLine('funnel.record_failed', { kind: event.kind, error: error instanceof Error ? error.name : 'unknown' });
  }
}

/** Identity whose `register` also writes `signed_up` once the account exists. */
export function withSignupRecorded(identity: Identity, funnel: FunnelRecorder, clock: Clock): Identity {
  return {
    ...identity,
    async register(input) {
      const registered = await identity.register(input);
      await recordQuietly(funnel, { id: newId(), kind: 'signed_up', at: clock.now(), accountId: registered.accountId });
      return registered;
    },
  };
}

/** The studio whose `versions.revertTo` also writes `rollback_used` after a revert that took. */
export function withRollbackRecorded<S extends { readonly versions: CompatVersions }>(studio: S, funnel: FunnelRecorder, clock: Clock): S {
  return {
    ...studio,
    versions: {
      ...studio.versions,
      async revertTo(storeId, versionId, by) {
        const reverted = await studio.versions.revertTo(storeId, versionId, by);
        if (reverted.ok) await recordQuietly(funnel, { id: newId(), kind: 'rollback_used', at: clock.now(), storeRef: storeId, subjectId: reverted.versionId });
        return reverted;
      },
    },
  };
}
