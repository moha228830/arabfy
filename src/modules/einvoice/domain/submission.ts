// A signed document and what ZATCA answered (spec 18.9). The app reports what ZATCA said; this file is the one place that decides the
// document's state from it, when to try again, and when a document is late.
export const SUBMISSION_STATES = ['pending', 'reported', 'warnings', 'rejected'] as const;
export type SubmissionState = (typeof SUBMISSION_STATES)[number];

/** What an app tells the base about one sending: a fact, not a verdict. */
export type ReportKind = 'accepted' | 'accepted_with_warnings' | 'invalid' | 'clearance_required' | 'unavailable';

export interface ZatcaMessage {
  readonly type: 'info' | 'warning' | 'error';
  readonly code: string;
  readonly message: string;
}

export interface Reported {
  readonly kind: ReportKind;
  /** The HTTP status ZATCA answered, or none when it did not answer. */
  readonly status: number | null;
  readonly messages: readonly ZatcaMessage[];
}

/** ZATCA allows a simplified document to be reported within 24 hours of its issue. */
export const REPORT_WITHIN_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
const BACKOFF_CAP_MS = 60 * MINUTE_MS;
/** A document claimed for sending is left alone this long; a worker that died gives it back after that. */
export const CLAIM_MS = 3 * MINUTE_MS;

/** The state a final answer leads to; undefined when the answer is not final (the document is sent again later). */
const FINAL: Readonly<Record<ReportKind, Exclude<SubmissionState, 'pending'> | undefined>> = {
  accepted: 'reported',
  accepted_with_warnings: 'warnings',
  invalid: 'rejected',
  clearance_required: 'rejected',
  unavailable: undefined,
};

export const stateAfter = (kind: ReportKind): Exclude<SubmissionState, 'pending'> | undefined => FINAL[kind];

/** The wait before the next try after `attempts` tries: a minute, doubling, at most an hour. */
export function backoffMs(attempts: number): number {
  return Math.min(MINUTE_MS * 2 ** Math.max(attempts - 1, 0), BACKOFF_CAP_MS);
}

/** A document still not reported 24 hours after it was issued. */
export const isOverdue = (state: SubmissionState, issuedAt: Date, now: Date): boolean => state === 'pending' && now.getTime() - issuedAt.getTime() > REPORT_WITHIN_MS;

/** The code a refusal that is not one of ZATCA's own is kept under (clearance is not part of this build). */
export const CLEARANCE_CODE = 'clearance_required';
