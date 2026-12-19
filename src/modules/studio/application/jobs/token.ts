// The job token (spec 12.6): `<store id>.<secret>`. The store id is not a
// secret; it tells the verifier which store's rows to look in before it knows
// anything else, because row level security hides every other store. Only the
// SHA-256 of the whole token is stored.
import { createHash } from 'node:crypto';
import { JOB_LIMITS } from '../../domain/job.ts';

const SECRET_BYTES = 32;
const TOKEN_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

/** Room left over the time limits, so a token never dies a moment before its job's own limit does. */
export const TOKEN_SLACK_MS = 5 * 60 * 1000;

export function hashJobToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function newJobToken(storeId: string, random: (size: number) => Uint8Array): string {
  const secret = Buffer.from(random(SECRET_BYTES)).toString('base64url');
  return `${storeId}.${secret}`;
}

/** The store a token names, or undefined when it is not shaped like a token. */
export function storeOfToken(token: string): string | undefined {
  return TOKEN_PATTERN.exec(token)?.[1];
}

/** How long a new token lives: the longest a job may queue plus the longest it may work. */
export function initialTokenExpiry(now: Date): Date {
  return new Date(now.getTime() + JOB_LIMITS.queuedTimeoutMs + JOB_LIMITS.workTimeoutMs + TOKEN_SLACK_MS);
}

/** After an answer: what is left of the work time, plus the slack. */
export function resumedTokenExpiry(now: Date, workMs: number): Date {
  return new Date(now.getTime() + Math.max(0, JOB_LIMITS.workTimeoutMs - workMs) + TOKEN_SLACK_MS);
}
