// The page's own error reports (`POST /api/errors/client`, nobel's `errorRoutes.ts`).
// Open to a visitor with no session (the page that fails to sign someone in is
// the one most worth hearing from), so it is held by what can hold it: a body of
// at most 8 KB, a limit per address, and every field cut short before it is
// logged. Nothing about the reporter is kept: no account, no address, no token.
// What is kept is the page's own words with anything that looks like an e-mail,
// a phone number or a query string taken out, under the request's trace id.
import { Refusal } from './refusal.ts';
import type { HitCounter } from './start-ports.ts';
import * as words from '../domain/start-messages.ts';

export const CLIENT_ERROR_MAX_BYTES = 8 * 1024;
const PER_MINUTE = 10;
const MINUTE_MS = 60_000;

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu;
const NUMBER = /\+?\d[\d\s().-]{6,}\d/gu;
const QUERY = /[?#][^\s)'"]*/gu;

/** The text with what could name a person taken out, cut to `max`. */
export function scrub(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  return value.replaceAll(QUERY, '').replaceAll(EMAIL, '[email]').replaceAll(NUMBER, '[number]').slice(0, max);
}

export interface ClientErrorLine {
  readonly traceId: string;
  readonly message: string;
  readonly source: string | undefined;
  readonly line: number | undefined;
  readonly column: number | undefined;
  readonly stack: string | undefined;
  readonly page: string | undefined;
  readonly agent: string | undefined;
}

function whole(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 10_000_000 ? value : undefined;
}

/** The line to log for a report, or undefined when it says nothing; throws a 429 for an address that reports too much. */
export function clientErrorLine(hits: HitCounter, ip: string, traceId: string, raw: unknown): ClientErrorLine | undefined {
  const wait = hits.hit(`client-error:${ip}`, PER_MINUTE, MINUTE_MS);
  if (wait !== undefined) throw new Refusal(429, words.PAGE_TOO_MANY, wait);
  const body: Record<string, unknown> = typeof raw === 'object' && raw !== null ? Object.fromEntries(Object.entries(raw)) : {};
  const message = scrub(body['message'], 500);
  if (message === undefined) return undefined;
  return {
    traceId,
    message,
    source: scrub(body['source'], 300),
    line: whole(body['line']),
    column: whole(body['column']),
    stack: scrub(body['stack'], 1500),
    page: scrub(body['page'], 300),
    agent: scrub(body['agent'], 200),
  };
}
