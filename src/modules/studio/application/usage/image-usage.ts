// The image side of the ledger (BLD-18). The tools door calls `reserve` before it
// asks the image provider (the caps are checked, a pending row is written) and
// `settle` after (the real cost is recorded). The spend counts against the same
// three caps as model requests, so an image is deducted from the account's
// balance by the ledger itself: balance = cap - spent.
import type { Clock } from '../../../../kernel/clock.ts';
import type { CapHit, JobTokenClaims } from '../../domain/usage.ts';
import { checkCaps } from './caps.ts';
import type { CapDeps, FailureKind, ReservationLock, UsageLedger, UsageRef } from './ports.ts';

export interface ImageUsageDeps extends CapDeps {
  readonly lock: ReservationLock;
  readonly ledger: UsageLedger;
  readonly clock: Clock;
}

export type ImageReservation =
  | { readonly ok: true; readonly entry: UsageRef }
  | { readonly ok: false; readonly cap: CapHit };

export interface ImageUsage {
  /** Checks the three caps and writes a pending `image` row; refuses with the cap that is reached. */
  reserve(claims: JobTokenClaims, estimateMicroUsd: bigint, model?: string): Promise<ImageReservation>;
  /** Records the cost the image provider reported. False when the row was already settled. */
  settle(entry: UsageRef, costMicroUsd: bigint, providerId?: string): Promise<boolean>;
  /** The image failed and cost nothing: the row settles at zero. */
  fail(entry: UsageRef, errorKind?: FailureKind): Promise<boolean>;
}

export function createImageUsage(deps: ImageUsageDeps): ImageUsage {
  return {
    async reserve(claims, estimateMicroUsd, model) {
      return deps.lock.withAccount(claims.accountId, async (): Promise<ImageReservation> => {
        const now = deps.clock.now();
        const cap = await checkCaps(deps, claims, now);
        if (cap !== undefined) return { ok: false, cap };
        const entry = await deps.ledger.open({
          storeId: claims.storeId,
          jobId: claims.jobId,
          accountId: claims.accountId,
          kind: 'image',
          estimateMicroUsd,
          ...(model === undefined ? {} : { model }),
          createdAt: now,
        });
        return { ok: true, entry };
      });
    },

    settle: (entry, costMicroUsd, providerId) =>
      deps.ledger.settle(entry, {
        status: 'settled',
        costMicroUsd,
        ...(providerId === undefined ? {} : { providerId }),
        settledAt: deps.clock.now(),
      }),

    fail: (entry, errorKind = 'unknown') =>
      deps.ledger.settle(entry, { status: 'settled', costMicroUsd: 0n, errorKind, settledAt: deps.clock.now() }),
  };
}
