// What every job use case shares: the store, the clock, and where randomness
// and ids come from. All three can be replaced in a test.
import { randomBytes } from 'node:crypto';
import { systemClock, type Clock } from '../../../../kernel/clock.ts';
import { newId } from '../../../../kernel/ids.ts';
import type { JobStore } from './ports.ts';

export interface JobsDeps {
  readonly store: JobStore;
  readonly clock?: Clock;
  readonly random?: (size: number) => Uint8Array;
  readonly newId?: () => string;
  /** The version a build would start from now (the head of the working draft, or the live one): recorded as the job's base when it is queued. */
  readonly headOf?: (storeId: string) => Promise<string | undefined>;
}

export interface JobsContext {
  readonly store: JobStore;
  readonly clock: Clock;
  readonly random: (size: number) => Uint8Array;
  readonly newId: () => string;
  readonly headOf: ((storeId: string) => Promise<string | undefined>) | undefined;
}

export function contextOf(deps: JobsDeps): JobsContext {
  return {
    store: deps.store,
    clock: deps.clock ?? systemClock,
    random: deps.random ?? randomBytes,
    newId: deps.newId ?? newId,
    headOf: deps.headOf,
  };
}
