// What the program does on its own, on timers (spec 14, 15): the outbox dispatcher that delivers every
// announced event to its consumers, the notifications worker that sends mail and writes reminders, and
// the build success check (BLD-13), the daily retention pass that erases stores closed for 31 days. The two sweeps that end what nobody answered
// (orders past their confirmation time, carts idle for 30 days) run here as well. Each is safe beside a second copy of
// itself on another process: every run first takes the job's lease (kernel/job-leases.ts), so two workers on one database
// run each job once per interval and a stopped one hands its jobs over; the dispatcher also claims an event with FOR UPDATE SKIP LOCKED, the worker locks
// the mail it sends, and retention is idempotent (a store already purged is not listed again).
//
// A timer never overlaps itself: the next wait starts after the run ends. `stop` clears the timers and
// waits for the run in flight, so the database is not closed under it. A process whose role is `web` starts none.
import { randomUUID } from 'node:crypto';
import { runsJobs, type AppConfig } from '../config.ts';
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { createDispatcher, type Dispatcher, type EventConsumer } from '../kernel/events/index.ts';
import type { DeliveryWorker } from '../modules/developers/index.ts';
import type { Maintenance, ReportExportService } from '../modules/reports/index.ts';
import { createJobLeases, type JobLeases } from '../kernel/job-leases.ts';
import { createRetention, type Retention } from '../modules/admin/index.ts';
import { createStoreFileEraser } from '../modules/admin/infra/store-file-eraser.ts';
import { createPostgresPurge } from '../modules/admin/infra/postgres-purge.ts';
import { createFunnelConsumer } from '../modules/metrics/index.ts';
import { createPostgresFunnelRecorder, insertFunnelEvent } from '../modules/metrics/infra/postgres-funnel.ts';
import type { FunnelRecorder } from '../modules/metrics/index.ts';
import type { Mailer } from '../modules/notifications/index.ts';
import type { ProviderCalls } from '../kernel/providers/provider-calls.ts';
import { composeMail } from './mail.ts';
import { createPostgresNotifications, type Notifications } from '../modules/notifications/infra/create-notifications.ts';
import { createBuildSuccessCheck } from '../modules/studio/infra/health/postgres-build-success.ts';
import type { CheckoutService } from '../modules/checkout/index.ts';
import type { OrdersService } from '../modules/orders/index.ts';
import type { AppsService } from '../modules/apps/index.ts';
import type { EinvoiceService } from '../modules/einvoice/index.ts';
import type { PaymentsService } from '../modules/payments/index.ts';
import type { StoresService } from '../modules/stores/index.ts';
import { safeError } from '../kernel/redact.ts';
import { logLine } from './log.ts';
import { createMediaStorage } from './media-storage.ts';

/** How often each background job runs, in milliseconds. A test gives short ones; the program uses the defaults. */
export interface BackgroundIntervals {
  /** The outbox dispatcher: every announced event reaches its consumers within about this long. */
  readonly dispatchMs: number;
  /** The notifications worker: reminders, then the mail that is due. */
  readonly workerMs: number;
  /** The expiry of orders the merchant did not answer in time. */
  readonly expireMs: number;
  /** The retention pass (and the sweep of idle carts, which is as slow). */
  readonly retentionMs: number;
  /** The build success check (spec 18, BLD-13): the rate of the newest real jobs, and its alert. */
  readonly buildSuccessMs: number;
  /** The end of payment holds whose time is up (spec 18.3). */
  readonly holdSweepMs: number;
  /** The notifications of apps that wait for their work (spec 18.4), and the refunds that wait for their gateway. */
  readonly appsMs: number;
  /** The tracking sweep of the carriers that send no notifications (spec 18.7.1). */
  readonly trackingMs: number;
  /** The signing of the documents part A issued and the sending of the signed ones to ZATCA (spec 18.9). */
  readonly einvoiceMs: number;
  /** The rolling up of the visit hits and the upkeep of their tables (spec 18.11). */
  readonly trafficMs: number;
  /** The sweep of live preview snapshots nobody keeps alive (SCL-7). */
  readonly liveSweepMs: number;
  /** The sweep of the kept answers of requests that carried an Idempotency-Key, once they have expired (SCL-16). */
  readonly idempotencySweepMs: number;
  /** The marking of carts left behind with a contact (spec 18.6): a small batch per store, round after round. */
  readonly abandonedMs: number;
  /** The counting of the report aggregates from the raw tables, for the stores that are not done (spec 18.10). */
  readonly reportsBackfillMs: number;
  /** The daily check of the report aggregates against the raw tables. */
  readonly reportsVerifyMs: number;
  /** The making of the exports the merchants asked for. */
  readonly exportsMs: number;
  /** The sending of the webhook deliveries that are due (spec 18.12). */
  readonly webhooksMs: number;
  /** The wait before the first retention pass after start. */
  readonly retentionFirstMs: number;
}

export const DEFAULT_INTERVALS: BackgroundIntervals = { dispatchMs: 2000, workerMs: 30_000, expireMs: 60_000, holdSweepMs: 30_000, appsMs: 5000, trackingMs: 5 * 60_000, einvoiceMs: 10_000, trafficMs: 60_000, buildSuccessMs: 60_000, liveSweepMs: 60_000, idempotencySweepMs: 60 * 60 * 1000, abandonedMs: 5 * 60 * 1000, reportsBackfillMs: 15_000, reportsVerifyMs: 24 * 60 * 60 * 1000, exportsMs: 3000, webhooksMs: 1000, retentionMs: 24 * 60 * 60 * 1000, retentionFirstMs: 60_000 };

export interface Background {
  readonly dispatcher: Dispatcher;
  readonly notifications: Notifications;
  readonly retention: Retention;
  /** Writes funnel events the outbox does not carry (spec 18); ids and a time only. */
  readonly funnel: FunnelRecorder;
  /** Starts the timers; call after the listeners are open. */
  begin(): void;
  /** Clears the timers and waits for the runs in flight. */
  halt(): Promise<void>;
}

export interface ReportsJobs {
  readonly consumer: EventConsumer;
  readonly maintenance: Pick<Maintenance, 'backfill' | 'verify'>;
  readonly exports: Pick<ReportExportService, 'runDue' | 'sweep'>;
}

export interface WebhooksJobs {
  readonly consumer: EventConsumer;
  readonly worker: Pick<DeliveryWorker, 'runDue' | 'drain' | 'sweep'>;
}

export interface BackgroundInput {
  /** The jobs of reviews and campaigns (spec 18.15). */
  readonly campaigns?: readonly { readonly name: string; readonly run: () => Promise<unknown>; readonly everyMs: number }[] | undefined;
  readonly config: AppConfig;
  readonly db: Database;
  readonly clock: Clock;
  readonly stores: Pick<StoresService, 'deleteClosedStores'>;
  readonly orders: Pick<OrdersService, 'expireDue'>;
  /** The payments module, whose holds the sweep ends. Absent: nothing is swept. */
  readonly payments?: Pick<PaymentsService, 'expireDue' | 'forwardDue'> | undefined;
  /** The apps' entry, whose recorded notifications the worker does the work of. Absent: nothing is run. */
  readonly apps?: Pick<AppsService, 'runDue'> | undefined;
  /** The e-invoicing module, whose documents the worker signs and sends (spec 18.9). Absent: nothing is run. */
  readonly einvoice?: Pick<EinvoiceService, 'signDue' | 'reportDue'> | undefined;
  /** The visit counting's job (spec 18.11). Absent: nothing is rolled up. */
  readonly traffic?: { run(): Promise<void> } | undefined;
  /** The carriers that send no notifications, and what asks them about open parcels (spec 18.7.1). Absent: nothing is swept. */
  readonly tracking?: { readonly apps: readonly string[]; sweep(options: { readonly apps: readonly string[]; readonly everyMs: number }): Promise<{ readonly asked: number; readonly failed: number }> } | undefined;
  readonly checkout: Pick<CheckoutService, 'sweepIdleCarts'> & Partial<Pick<CheckoutService, 'detectAbandonedCarts'>>;
  /** The live preview snapshots, which the sweep clears of what a dead worker left. */
  readonly live: { sweep(): Promise<number> };
  /** The report aggregates and exports (spec 18.10). Absent: nothing is counted or made. */
  readonly reports?: ReportsJobs | undefined;
  /** The marketing apps' consumers and jobs (spec 18.16). Absent: nothing is queued or sent. */
  readonly pixels?: { readonly consumers: readonly EventConsumer[]; readonly jobs: readonly { readonly name: string; run(): Promise<unknown> }[] } | undefined;
  /** The webhook deliveries (spec 18.12). Absent: nothing is queued or sent. */
  readonly webhooks?: WebhooksJobs | undefined;
  /** Gift cards and loyalty (spec 18.14). Absent: no card is made and no points move on their own. */
  readonly marketing?: { readonly consumers: readonly EventConsumer[]; sendCardMails(): Promise<number>; runLoyalty(): Promise<unknown> } | undefined;
  /** The kept answers of idempotent requests, which the sweep clears once they have expired. Absent: nothing is swept. */
  readonly idempotency?: { sweep(): Promise<number> } | undefined;
  readonly intervals?: Partial<BackgroundIntervals> | undefined;
  /** Told how each run of a job ended (spec 18.1: the job metrics). */
  readonly jobRun?: ((job: string, result: 'ok' | 'failed', intervalSeconds: number) => void) | undefined;
  /** Every call to an outside provider goes through it (spec 18.1). */
  readonly providers: ProviderCalls;
}

/** The mail leaves the way the settings say (MAIL_TRANSPORT): see compose/mail.ts. */
export function notificationMailer(config: AppConfig, providers: ProviderCalls): Mailer {
  return composeMail(config.mail, logLine, providers).notifications;
}

interface Repeating {
  start(): void;
  stop(): Promise<void>;
}

/**
 * What a failed background run logs: the error's safe code, type and frames (kernel/redact),
 * so a refused database login reads `28P01`, not a bare `error`. No message: it may hold values.
 */
export function failureFields(error: unknown): Record<string, unknown> {
  return { error: safeError(error) };
}

function repeating(leases: JobLeases, name: string, task: () => Promise<unknown>, firstMs: number, everyMs: number, jobRun: BackgroundInput['jobRun']): Repeating {
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  let stopped = true;
  const schedule = (afterMs: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      inFlight = leases.runLeased(name, everyMs, task).then(
        (ran) => {
          // A tick another worker holds the lease for is not a run of this one.
          if (ran) jobRun?.(name, 'ok', everyMs / 1000);
        },
        (error: unknown) => {
          jobRun?.(name, 'failed', everyMs / 1000);
          logLine(`${name}.failed`, failureFields(error));
        },
      );
      void inFlight.then(() => schedule(everyMs));
    }, afterMs);
    timer.unref();
  };
  return {
    start() {
      stopped = false;
      schedule(firstMs);
    },
    async stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      await inFlight;
    },
  };
}

export function composeBackground(input: BackgroundInput): Background {
  const { config, db, clock } = input;
  const intervals = { ...DEFAULT_INTERVALS, ...input.intervals };
  const notifications = createPostgresNotifications({ db, mailer: notificationMailer(config, input.providers), clock, log: logLine });
  const dispatcher = createDispatcher({ db, clock });
  dispatcher.register(notifications.consumer);
  dispatcher.register(createFunnelConsumer((context, event) => insertFunnelEvent(context.tx, event), () => clock.now()));
  if (input.reports !== undefined) dispatcher.register(input.reports.consumer);
  if (input.webhooks !== undefined) dispatcher.register(input.webhooks.consumer);
  for (const consumer of input.marketing?.consumers ?? []) dispatcher.register(consumer);
  for (const consumer of input.pixels?.consumers ?? []) dispatcher.register(consumer);
  const buildSuccess = createBuildSuccessCheck({ db, clock });
  const retention = createRetention({
    stores: input.stores,
    purge: createPostgresPurge(db),
    files: createStoreFileEraser(createMediaStorage(config.media)),
    clock,
  });
  const leases = createJobLeases({ db, holder: `${config.instance}-${randomUUID().slice(0, 8)}`, onError: (error) => logLine('lease.failed', failureFields(error)) });
  const { idempotency, payments, apps, tracking, einvoice, reports, traffic, webhooks, marketing } = input;
  const detectAbandoned = input.checkout.detectAbandonedCarts?.bind(input.checkout);
  const jobs = [
    repeating(leases, 'outbox', () => dispatcher.runOnce(), intervals.dispatchMs, intervals.dispatchMs, input.jobRun),
    repeating(leases, 'notifications', () => notifications.worker.runOnce(), intervals.workerMs, intervals.workerMs, input.jobRun),
    repeating(leases, 'expiry', () => input.orders.expireDue(), intervals.expireMs, intervals.expireMs, input.jobRun),
    ...(payments === undefined ? [] : [repeating(leases, 'payment_holds', () => payments.expireDue(), intervals.holdSweepMs, intervals.holdSweepMs, input.jobRun)]),
    ...(apps === undefined ? [] : [repeating(leases, 'app_inbound', () => apps.runDue(), intervals.appsMs, intervals.appsMs, input.jobRun)]),
    ...(tracking === undefined || tracking.apps.length === 0
      ? []
      : [
          repeating(
            leases,
            'carrier_tracking',
            async () => {
              const done = await tracking.sweep({ apps: tracking.apps, everyMs: intervals.trackingMs });
              if (done.failed > 0) logLine('carrier_tracking.failed', { asked: done.asked, failed: done.failed });
              return done;
            },
            intervals.trackingMs,
            intervals.trackingMs,
            input.jobRun,
          ),
        ]),
    ...(einvoice === undefined
      ? []
      : [
          repeating(leases, 'einvoice_sign', () => einvoice.signDue(), intervals.einvoiceMs, intervals.einvoiceMs, input.jobRun),
          repeating(leases, 'einvoice_report', () => einvoice.reportDue(), intervals.einvoiceMs, intervals.einvoiceMs, input.jobRun),
        ]),
    ...(payments === undefined ? [] : [repeating(leases, 'refund_forwards', () => payments.forwardDue(), intervals.appsMs, intervals.appsMs, input.jobRun)]),
    ...(traffic === undefined ? [] : [repeating(leases, 'traffic_rollup', () => traffic.run(), intervals.trafficMs, intervals.trafficMs, input.jobRun)]),
    ...(input.pixels?.jobs ?? []).map((job) => repeating(leases, job.name, () => job.run(), intervals.appsMs, intervals.appsMs, input.jobRun)),
    repeating(leases, 'build_success', () => buildSuccess.run(), intervals.buildSuccessMs, intervals.buildSuccessMs, input.jobRun),
    repeating(leases, 'live_sweep', () => input.live.sweep(), intervals.liveSweepMs, intervals.liveSweepMs, input.jobRun),
    ...(idempotency === undefined ? [] : [repeating(leases, 'idempotency_sweep', () => idempotency.sweep(), intervals.idempotencySweepMs, intervals.idempotencySweepMs, input.jobRun)]),
    repeating(leases, 'retention', () => retention.run(), intervals.retentionFirstMs, intervals.retentionMs, input.jobRun),
    repeating(leases, 'carts', () => input.checkout.sweepIdleCarts(), intervals.retentionFirstMs, intervals.retentionMs, input.jobRun),
    ...(reports === undefined
      ? []
      : [
          repeating(leases, 'reports_backfill', () => reports.maintenance.backfill(), intervals.reportsBackfillMs, intervals.reportsBackfillMs, input.jobRun),
          repeating(leases, 'reports_verify', () => reports.maintenance.verify(), intervals.retentionFirstMs, intervals.reportsVerifyMs, input.jobRun),
          repeating(leases, 'report_exports', () => reports.exports.runDue(), intervals.exportsMs, intervals.exportsMs, input.jobRun),
          repeating(leases, 'report_export_sweep', () => reports.exports.sweep(), intervals.retentionFirstMs, intervals.idempotencySweepMs, input.jobRun),
        ]),
    ...(marketing === undefined
      ? []
      : [
          repeating(leases, 'gift_card_mail', () => marketing.sendCardMails(), intervals.workerMs, intervals.workerMs, input.jobRun),
          repeating(leases, 'loyalty_due', () => marketing.runLoyalty(), intervals.retentionFirstMs, intervals.idempotencySweepMs, input.jobRun),
        ]),
    ...(webhooks === undefined
      ? []
      : [
          repeating(leases, 'webhook_deliveries', () => webhooks.worker.runDue(), intervals.webhooksMs, intervals.webhooksMs, input.jobRun),
          repeating(leases, 'webhook_sweep', () => webhooks.worker.sweep(), intervals.retentionFirstMs, intervals.retentionMs, input.jobRun),
        ]),
    ...(input.campaigns ?? []).map((job) => repeating(leases, job.name, job.run, job.everyMs, job.everyMs, input.jobRun)),
    ...(detectAbandoned === undefined ? [] : [repeating(leases, 'abandoned_carts', () => detectAbandoned(), intervals.abandonedMs, intervals.abandonedMs, input.jobRun)]),
  ];
  return {
    dispatcher,
    notifications,
    retention,
    funnel: createPostgresFunnelRecorder(db),
    begin() {
      if (!runsJobs(config.role)) return;
      for (const job of jobs) job.start();
    },
    async halt() {
      await Promise.all(jobs.map((job) => job.stop()));
      // Deliveries a run started keep going after it returns; wait for them before the database closes.
      await webhooks?.worker.drain();
    },
  };
}
