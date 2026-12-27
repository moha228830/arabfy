// What runs on a timer (spec 18.11, TRF-10): the partitions and the old data, then the hits read into hourly numbers,
// window after window until it has caught up. Each run is safe to repeat and to resume.
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { TrafficMaintenance } from './ports.ts';

/** Windows read in one run; a long outage is caught up over the runs after it. */
const MAX_WINDOWS = 24;

export interface TrafficJobs {
  run(): Promise<void>;
}

export function createTrafficJobs(deps: { readonly maintenance: TrafficMaintenance; readonly clock?: Clock }): TrafficJobs {
  const clock = deps.clock ?? systemClock;
  return {
    async run() {
      const at = clock.now();
      await deps.maintenance.maintain(at);
      for (let i = 0; i < MAX_WINDOWS; i += 1) {
        if ((await deps.maintenance.rollup(at)) < 0) return;
      }
    },
  };
}
