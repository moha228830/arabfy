// Milestone 25 part B put together (spec 18.11): the visit counting of the stores' listener (the script, the beacon, the
// cart's events), the merchant's read of the numbers, and the job that rolls the hits up.
import type { FastifyInstance } from 'fastify';
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import type { Dictionary, Language } from '../kernel/http/messages.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import type { UrlConfig } from '../kernel/http/urls.ts';
import { timeZoneOf } from '../modules/overview/index.ts';
import { isCurrencyCode } from '../kernel/money/currencies.ts';
import { createTrafficJobs, createTrafficRecorder, createTrafficReports, type TrafficJobs } from '../modules/traffic/index.ts';
import { beaconTag } from '../modules/traffic/http/beacon-script.ts';
import { installCommerceCounting } from '../modules/traffic/http/commerce-hook.ts';
import { TRAFFIC_MESSAGES } from '../modules/traffic/http/messages.ts';
import { trafficRoutes } from '../modules/traffic/http/report-routes.ts';
import { visitRoutes, type StoreLookup } from '../modules/traffic/http/storefront-routes.ts';
import { createPostgresTrafficReader } from '../modules/traffic/infra/postgres-report.ts';
import { createPostgresTrafficMaintenance, createPostgresTrafficWriter } from '../modules/traffic/infra/postgres-traffic.ts';
import { logLine } from './log.ts';

export interface TrafficStorefront {
  /** The tag the storefront puts on a store page. */
  readonly tag: (page: { readonly page: string; readonly id: string | undefined }) => string;
  /** Put on the storefront listener before its routes: the script, the beacon and the counting of the cart's events. */
  install(app: FastifyInstance, stores: StoreLookup, urls: UrlConfig): void;
}

export interface M25bComposition {
  readonly jobs: TrafficJobs;
  readonly storefront: TrafficStorefront;
  readonly plugins: readonly RoutePlugin[];
  readonly messages: Readonly<Record<Language, Dictionary>>;
}

const warn = (event: string, fields: { readonly error: string }): void => logLine(event, fields);

export function composeM25b(input: { readonly db: Database; readonly clock: Clock }): M25bComposition {
  const { db, clock } = input;
  const recorder = createTrafficRecorder({ writer: createPostgresTrafficWriter(db), clock });
  const reports = createTrafficReports({ reader: createPostgresTrafficReader(db), zoneOf: (currency) => (isCurrencyCode(currency) ? timeZoneOf(currency) : 'UTC'), clock });
  return {
    jobs: createTrafficJobs({ maintenance: createPostgresTrafficMaintenance(db), clock }),
    storefront: {
      tag: beaconTag,
      install(app, stores, urls) {
        installCommerceCounting(app, { recorder, stores, urls, warn });
        void app.register(visitRoutes({ recorder, stores, urls, warn }));
      },
    },
    plugins: [trafficRoutes({ reports })],
    messages: TRAFFIC_MESSAGES,
  };
}
