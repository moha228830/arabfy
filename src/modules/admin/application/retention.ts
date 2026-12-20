// The worker's job after 30 days (spec 17, SEC-12): delete the stores closed that long ago, then
// erase what they held. The two steps are separate on purpose. The deletion is the stores
// module's (one move, judged by the database); the erasure finds its own work (every deleted
// store not yet marked purged), so a crash between them, or a disk that was down, is picked up
// by the next run. The files go first and the rows after, because the mark that says "purged"
// is the last thing written: a failure before it leaves the store to be done again.
import type { Clock } from '../../../kernel/clock.ts';
import type { FileEraser, PurgeRepository } from './ports.ts';

export interface RetentionDeps {
  readonly stores: { deleteClosedStores(now: Date): Promise<readonly string[]> };
  readonly purge: PurgeRepository;
  readonly files: FileEraser;
  readonly clock: Clock;
}

export interface RetentionResult {
  readonly deleted: readonly string[];
  readonly purged: readonly string[];
}

export interface Retention {
  /** One pass; the server schedules it (daily is enough). A store that cannot be purged does not stop the others, and the first failure is thrown at the end. */
  run(now?: Date): Promise<RetentionResult>;
}

export function createRetention(deps: RetentionDeps): Retention {
  return {
    async run(at) {
      const now = at ?? deps.clock.now();
      const deleted = await deps.stores.deleteClosedStores(now);
      const purged: string[] = [];
      let failure: unknown;
      for (const storeId of await deps.purge.unpurged()) {
        try {
          await deps.files.eraseStoreFiles(storeId);
          await deps.purge.purge(storeId, now);
          purged.push(storeId);
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure !== undefined) throw failure instanceof Error ? failure : new Error('retention failed');
      return { deleted, purged };
    },
  };
}
