// A row not settled within 15 minutes (the provider call died, the process was
// restarted, the stream was cut) is settled by its estimate, and logged: the
// money is counted as probably spent rather than forgotten.
import type { Clock } from '../../../../kernel/clock.ts';
import { USAGE_SETTLE_WITHIN_MS } from '../../domain/usage.ts';
import type { StaleEntry, UsageLedger } from './ports.ts';

export interface StaleDeps {
  readonly ledger: UsageLedger;
  readonly clock: Clock;
  readonly log: (line: string) => void;
}

export async function settleStaleEntries(deps: StaleDeps): Promise<readonly StaleEntry[]> {
  const now = deps.clock.now();
  const cutoff = new Date(now.getTime() - USAGE_SETTLE_WITHIN_MS);
  const settled = await deps.ledger.settleStale(cutoff, now);
  for (const entry of settled) {
    deps.log(
      `usage.settled_by_estimate entry=${entry.id} store=${entry.storeId} job=${entry.jobId} kind=${entry.kind} ` +
        `estimate_micro_usd=${entry.estimateMicroUsd.toString()}`,
    );
  }
  return settled;
}
