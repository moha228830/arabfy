// Shared set-up of the visit counting tests (spec 18.11): the real recorder, jobs and report on a cloned database, with
// a clock the test moves.
import { createFixedClock, type FixedClock } from '../../src/kernel/clock.ts';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { createTrafficJobs, createTrafficRecorder, createTrafficReports, parseBeacon, type TrafficRecorder, type TrafficReports, type Visit } from '../../src/modules/traffic/index.ts';
import { createPostgresTrafficReader } from '../../src/modules/traffic/infra/postgres-report.ts';
import { createPostgresTrafficMaintenance, createPostgresTrafficWriter } from '../../src/modules/traffic/infra/postgres-traffic.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { seedStore } from '../themes/db-seed.ts';

export const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export interface TrafficRig {
  readonly td: TestDatabase;
  readonly clock: FixedClock;
  readonly recorder: TrafficRecorder;
  readonly reports: TrafficReports;
  store(subdomain: string): Promise<string>;
  view(storeId: string, ip: string, fields?: Readonly<Record<string, string>>, agent?: string): Promise<void>;
  /** Lets a minute pass, maintains the partitions and reads the hits. */
  roll(): Promise<void>;
  owner(storeId: string): Actor;
  rows<T extends object>(text: string, values?: readonly unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

export async function startRig(start = new Date('2030-05-06T10:00:00Z')): Promise<TrafficRig> {
  const td = await createTestDatabase();
  const clock = createFixedClock(start);
  const recorder = createTrafficRecorder({ writer: createPostgresTrafficWriter(td.db), clock });
  const reports = createTrafficReports({ reader: createPostgresTrafficReader(td.db), zoneOf: () => 'Asia/Riyadh', clock });
  const maintenance = createPostgresTrafficMaintenance(td.db);
  return {
    td,
    clock,
    recorder,
    reports,
    async store(subdomain) {
      return (await seedStore(td, subdomain, { currency: 'SAR' })).id;
    },
    async view(storeId, ip, fields = { p: 'home' }, agent = BROWSER) {
      const beacon = parseBeacon(JSON.stringify(fields));
      if (beacon === undefined) throw new Error('not a beacon');
      const visit: Visit = { storeId, ip, userAgent: agent, host: 'shop.stores.localhost' };
      await recorder.view(visit, beacon);
    },
    // Time moves on, as it does: a hit is never older than what the roll-up has already read.
    async roll() {
      clock.advance(MINUTE);
      await createTrafficJobs({ maintenance, clock }).run();
    },
    owner: (storeId) => ({ kind: 'owner', id: 'owner', storeId, scopes: OWNER_SCOPES }),
    async rows<T extends object>(text: string, values: readonly unknown[] = []) {
      return (await td.admin.query<T>(text, [...values])).rows;
    },
    close: () => td.drop(),
  };
}
