// The two jobs that keep the aggregates true (spec 18.10): the backfill that builds a store's tables from the raw ones, a
// page at a time and from where it stopped, again when the definition's version changes; and the daily check that counts a
// sample of store days again and reports a difference (the store and the day, nothing about a person).
import type { Day } from '../domain/reports.ts';

/** The version of the definition of the aggregates (report_facts_of). Raise it to build every store again. */
export const AGGREGATE_VERSION = 1;
/** Orders one transaction of the backfill counts. */
export const BACKFILL_PAGE = 100;

export interface MaintenanceRepository {
  /** The stores whose backfill is not done at this version. */
  unfinished(version: number, limit: number): Promise<readonly string[]>;
  /** One page in one transaction: true when the store is done. A store at another version is emptied first. */
  backfillPage(storeId: string, version: number, pageSize: number): Promise<boolean>;
  /** Stores built at this version, to check, in random order. */
  sample(version: number, limit: number): Promise<readonly string[]>;
  /** A recent day with activity, checked against the raw tables; undefined when there is nothing to check (or events still wait). */
  checkDay(storeId: string): Promise<{ readonly day: Day; readonly matches: boolean } | undefined>;
}

export interface MaintenanceDeps {
  readonly repository: MaintenanceRepository;
  readonly mismatch: (storeId: string, day: Day) => void;
  readonly pageSize?: number;
  readonly version?: number;
}

export interface Maintenance {
  /** At most `pages` pages of the stores that wait; returns how many pages ran. */
  backfill(pages?: number): Promise<number>;
  verify(stores?: number): Promise<{ readonly checked: number; readonly mismatched: number }>;
}

export function createMaintenance(deps: MaintenanceDeps): Maintenance {
  const version = deps.version ?? AGGREGATE_VERSION;
  return {
    async backfill(pages = 20) {
      let ran = 0;
      let failure: unknown;
      for (const storeId of await deps.repository.unfinished(version, pages)) {
        // One store that cannot be counted must not hold back the ones after it; its failure is raised at the end.
        try {
          while (ran < pages) {
            ran += 1;
            if (await deps.repository.backfillPage(storeId, version, deps.pageSize ?? BACKFILL_PAGE)) break;
          }
        } catch (error) {
          failure ??= error;
        }
        if (ran >= pages) break;
      }
      if (failure !== undefined) throw failure;
      return ran;
    },
    async verify(stores = 20) {
      let checked = 0;
      let mismatched = 0;
      for (const storeId of await deps.repository.sample(version, stores)) {
        const result = await deps.repository.checkDay(storeId);
        if (result === undefined) continue;
        checked += 1;
        if (!result.matches) {
          mismatched += 1;
          deps.mismatch(storeId, result.day);
        }
      }
      return { checked, mismatched };
    },
  };
}
