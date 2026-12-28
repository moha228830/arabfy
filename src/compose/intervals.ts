// How often the background's jobs run (compose/background.ts): the platform's own and every feature's, which name theirs by key.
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
  /** The review invitations whose time came (spec 18.15). */
  readonly reviewInvitesMs: number;
  /** The sending of the campaigns that are due (spec 18.15). */
  readonly campaignSendsMs: number;
}

export const DEFAULT_INTERVALS: BackgroundIntervals = { dispatchMs: 2000, workerMs: 30_000, expireMs: 60_000, holdSweepMs: 30_000, appsMs: 5000, trackingMs: 5 * 60_000, einvoiceMs: 10_000, trafficMs: 60_000, buildSuccessMs: 60_000, liveSweepMs: 60_000, idempotencySweepMs: 60 * 60 * 1000, abandonedMs: 5 * 60 * 1000, reportsBackfillMs: 15_000, reportsVerifyMs: 24 * 60 * 60 * 1000, exportsMs: 3000, webhooksMs: 1000, retentionMs: 24 * 60 * 60 * 1000, retentionFirstMs: 60_000, reviewInvitesMs: 60_000, campaignSendsMs: 10_000 };
