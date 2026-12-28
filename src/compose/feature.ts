// What a feature hands the program (spec 5): a capability of the platform, such as customers or reviews, assembled by its
// own file in src/compose/ and named for what it does, not for the milestone that built it. The program does not
// know what a feature is made of: it takes the routes, the words of the refusals, the outbox consumers, the timed jobs
// and the storefront's parts of every feature, and gives each to the one server, catalogue, dispatcher or listener
// that runs it. Adding a feature is adding one entry to the list in main.ts.
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { EventConsumer } from '../kernel/events/index.ts';
import type { Dictionary, Language } from '../kernel/http/messages.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import type { UrlConfig } from '../kernel/http/urls.ts';
import type { PageEndSlot } from '../modules/checkout/http/page-end.ts';
import type { OrderExtras } from '../modules/checkout/http/tracking-routes.ts';
import type { PixelPage } from '../modules/themes/application/storefront/types.ts';
import type { CartPoints } from '../storefront-cart.ts';
import type { BackgroundIntervals } from './intervals.ts';

export type Messages = Readonly<Record<Language, Dictionary>>;

/** A job the background runs on a timer, under its lease. Its wait is one of the background's intervals, so a test's short waits apply. */
export interface FeatureJob {
  readonly name: string;
  run(): Promise<unknown>;
  /** The wait between two runs. */
  readonly every: keyof BackgroundIntervals;
  /** The wait before the first run; the same as `every` when absent. */
  readonly first?: keyof BackgroundIntervals;
}

/** What the stores' hot path tells a hook about a host's store. */
export interface StoreLookup {
  resolve(subdomain: string): Promise<{ readonly id: string; readonly status: string } | undefined>;
}

/** A feature's parts on the stores' listener. Each is optional; the listener runs without any of them. */
export interface StorefrontParts {
  /** Hooks and doors on the stores' listener, installed before the routes, so their hooks see them. */
  readonly install?: (app: FastifyInstance, context: { readonly stores: StoreLookup; readonly urls: UrlConfig }) => void;
  /** Pages of the checkout host. */
  readonly checkoutHost?: readonly FastifyPluginAsync[];
  /** A section of an order's own page on the checkout host. */
  readonly orderSection?: OrderExtras;
  /** What the end of a checkout-host page carries, from the page's facts (never from its HTML). */
  readonly pageEnd?: PageEndSlot;
  /** The words the checkout pages need from this feature. */
  readonly pageMessages?: Messages;
  /** The tag a store page carries for the visit count (one feature at most). */
  readonly beacon?: (page: { readonly page: string; readonly id: string | undefined }) => string;
  /** The tag and the policy a store page carries for the store's pixels (one feature at most). */
  readonly themePixels?: (storeId: string, page: PixelPage) => Promise<{ readonly tag: string; readonly policy: string } | undefined>;
  /** The points the cart shows the shopper would earn (one feature at most). */
  readonly cartPoints?: CartPoints;
}

export interface Feature {
  /** What it is, for the logs and the gates: a capability (`customers`, `reviews`), never a milestone. */
  readonly id: string;
  /** Its routes on the application server. */
  readonly routes?: readonly RoutePlugin[];
  /** The words of its refusals on the application server. */
  readonly messages?: Messages;
  /** Its consumers of the outbox. */
  readonly consumers?: readonly EventConsumer[];
  /** Its timed jobs. */
  readonly jobs?: readonly FeatureJob[];
  readonly storefront?: StorefrontParts;
  /** What it lets finish once its jobs have stopped (the webhook deliveries in flight), before the database closes. */
  readonly halt?: () => Promise<void>;
}

/** Every feature's part of one kind, in the list's order. */
export const routesOf = (features: readonly Feature[]): RoutePlugin[] => features.flatMap((feature) => feature.routes ?? []);
export const messagesOf = (features: readonly Feature[]): Messages[] => features.flatMap((feature) => (feature.messages === undefined ? [] : [feature.messages]));
export const consumersOf = (features: readonly Feature[]): EventConsumer[] => features.flatMap((feature) => feature.consumers ?? []);
export const jobsOf = (features: readonly Feature[]): FeatureJob[] => features.flatMap((feature) => feature.jobs ?? []);
export const storefrontOf = (features: readonly Feature[]): StorefrontParts[] => features.flatMap((feature) => (feature.storefront === undefined ? [] : [feature.storefront]));

/** Refuses a list where two features share an id or a job name: the second would be silently lost in the logs and the leases. */
export function checkFeatures(features: readonly Feature[]): void {
  const ids = new Set<string>();
  const jobs = new Set<string>();
  for (const feature of features) {
    if (ids.has(feature.id)) throw new Error(`feature ${feature.id} is listed twice`);
    ids.add(feature.id);
    for (const job of feature.jobs ?? []) {
      if (jobs.has(job.name)) throw new Error(`job ${job.name} is declared by two features`);
      jobs.add(job.name);
    }
  }
}
