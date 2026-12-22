// The stop button (spec 12.2 rule 5). The database goes first: the job is
// cancelled and its tokens are revoked in one transaction, so no new model
// request can start. Then what is already running is ended: the requests in
// flight at the relay, and the engine in this process. A stop that comes from
// another process reaches the engine through the heartbeat, which finds the
// lease gone within one beat (15 s, inside the 20 s the contract allows).
import type { CancelResult } from '../jobs/service.ts';
import { Stopped } from './lease.ts';
import { dropDraftsOfEnded } from './run-state.ts';
import type { RunnerDeps } from './ports.ts';
import type { JobAddress } from './run-job.ts';

export async function cancelJob(address: JobAddress, deps: Pick<RunnerDeps, 'jobs' | 'active' | 'abortRelay' | 'cleaner' | 'log'>): Promise<CancelResult> {
  const result = await deps.jobs.cancel(address);
  if (result.ok) {
    deps.abortRelay(address.jobId);
    deps.active.abort(address.jobId, new Stopped('cancelled'));
    // A stopped job keeps no work either (its theme was never saved), so its untouched data drafts go too.
    await dropDraftsOfEnded(deps, address);
  }
  return result;
}
