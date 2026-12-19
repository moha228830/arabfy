// JobTokenVerifier (spec 12.6): a token is good only while its job is live and
// not waiting for the merchant, and only until it expires or is revoked. A job
// that ended or was cancelled has its tokens revoked by the database in the
// same transaction; the state check here is the second lock on the same door.
import { systemClock, type Clock } from '../../../../kernel/clock.ts';
import type { JobTokenClaims, JobTokenVerifier } from '../../domain/usage.ts';
import type { JobStore } from './ports.ts';
import { hashJobToken, storeOfToken } from './token.ts';

export interface JobTokenVerifierDeps {
  readonly store: JobStore;
  readonly clock?: Clock;
}

export function createJobTokenVerifier(deps: JobTokenVerifierDeps): JobTokenVerifier {
  const clock = deps.clock ?? systemClock;
  return {
    async verify(token: string): Promise<JobTokenClaims | undefined> {
      const storeId = storeOfToken(token);
      if (storeId === undefined) return undefined;
      const hash = hashJobToken(token);
      const now = clock.now();
      const live = await deps.store.inTransaction(storeId, (tx) => tx.liveToken(hash, now));
      if (live === undefined) return undefined;
      return { jobId: live.jobId, storeId, accountId: live.accountId, scopes: live.scopes };
    },
  };
}
