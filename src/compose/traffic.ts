// The traffic feature (spec 18.11): the visit counting of the stores' listener (the script, the beacon, the
// cart's events), the merchant's read of the numbers, and the job that rolls the hits up.
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { timeZoneOf } from '../modules/overview/index.ts';
import { isCurrencyCode } from '../kernel/money/currencies.ts';
import { createTrafficJobs, createTrafficRecorder, createTrafficReports } from '../modules/traffic/index.ts';
import { beaconTag } from '../modules/traffic/http/beacon-script.ts';
import { installCommerceCounting } from '../modules/traffic/http/commerce-hook.ts';
import { TRAFFIC_MESSAGES } from '../modules/traffic/http/messages.ts';
import { trafficRoutes } from '../modules/traffic/http/report-routes.ts';
import { visitRoutes } from '../modules/traffic/http/storefront-routes.ts';
import { createPostgresTrafficReader } from '../modules/traffic/infra/postgres-report.ts';
import { createPostgresTrafficMaintenance, createPostgresTrafficWriter } from '../modules/traffic/infra/postgres-traffic.ts';
import type { Feature } from './feature.ts';
import { logLine } from './log.ts';

const warn = (event: string, fields: { readonly error: string }): void => logLine(event, fields);

export function composeTraffic(input: { readonly db: Database; readonly clock: Clock }): Feature {
  const { db, clock } = input;
  const recorder = createTrafficRecorder({ writer: createPostgresTrafficWriter(db), clock });
  const reports = createTrafficReports({ reader: createPostgresTrafficReader(db), zoneOf: (currency) => (isCurrencyCode(currency) ? timeZoneOf(currency) : 'UTC'), clock });
  const jobs = createTrafficJobs({ maintenance: createPostgresTrafficMaintenance(db), clock });
  return {
    id: 'traffic',
    routes: [trafficRoutes({ reports })],
    messages: TRAFFIC_MESSAGES,
    jobs: [{ name: 'traffic_rollup', run: () => jobs.run(), every: 'trafficMs' }],
    storefront: {
      // The script, the beacon and the counting of the cart's events, before the routes they count.
      beacon: beaconTag,
      install(app, { stores, urls }) {
        installCommerceCounting(app, { recorder, stores, urls, warn });
        void app.register(visitRoutes({ recorder, stores, urls, warn }));
      },
    },
  };
}
