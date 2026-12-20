// GET /api/projects/:id/events (spec 8, 13.3): the live stream, opened with a ticket that works
// once and for 60 seconds (IDN-8), never with the session token in the address. The route is
// public at the kernel (a stream is not a bearer request: `EventSource` cannot send a header), so
// the ticket is redeemed here and the store is checked the way every other project route checks it.
import { z } from 'zod';
import type { RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { CompatDeps } from '../application/deps.ts';
import { openFeed, type Frame } from '../application/events-feed.ts';
import { Refusal } from '../application/refusal.ts';
import { streamAccess } from '../application/stream-access.ts';

const Params = z.object({ id: z.string() });
const Query = z.object({ ticket: z.string().max(200).optional() });
/** Open streams for one account at a time: a tab left open and another opened must not pile up. */
const MAX_STREAMS_PER_ACCOUNT = 6;
const TOO_MANY = 'عدد كبير من نوافذ المشروع مفتوح على هذا الحساب. أغلِق نافذةً أو تبويبًا مفتوحًا على مشروعك ثمّ أعد المحاولة.';

export interface StreamTimings {
  /** How often the job's events are looked at. */
  readonly pollMs: number;
  /** How often a comment line keeps the connection from being judged idle. */
  readonly keepAliveMs: number;
}

export const STREAM_TIMINGS: StreamTimings = { pollMs: 600, keepAliveMs: 15_000 };

function pause(ms: number, until: Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void until.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const wire = (frame: Frame): string => `id: ${String(frame.id)}\ndata: ${JSON.stringify({ type: frame.type, payload: frame.payload })}\n\n`;

export function streamRoutes(routes: RouteScope, deps: CompatDeps, timings: StreamTimings = STREAM_TIMINGS): void {
  const open = new Map<string, number>();

  routes.get('/api/projects/:id/events', { kind: 'public' }, async ({ request, reply }) => {
    const ticket = parseInput(Query, request.query).ticket;
    let access;
    try {
      access = await streamAccess(deps, ticket, parseInput(Params, request.params).id);
      if ((open.get(access.principal.id) ?? 0) >= MAX_STREAMS_PER_ACCOUNT) throw new Refusal(429, TOO_MANY);
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send({ error: error.message });
      throw error;
    }
    const { principal, storeId, studio } = access;
    open.set(principal.id, (open.get(principal.id) ?? 0) + 1);
    const feed = openFeed(studio, storeId);
    await feed.poll();
    reply.hijack();
    const { raw } = reply;
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
    });
    raw.write(`retry: 3000\n: open\n\n`);
    const gone = new Promise<void>((resolve) => raw.once('close', resolve));
    const ended = { closed: false };
    void gone.then(() => {
      ended.closed = true;
    });
    let sinceWrite = 0;
    try {
      while (!ended.closed) {
        await pause(timings.pollMs, gone);
        if (ended.closed) break;
        const frames = await feed.poll();
        for (const frame of frames) raw.write(wire(frame));
        sinceWrite = frames.length > 0 ? 0 : sinceWrite + timings.pollMs;
        if (sinceWrite >= timings.keepAliveMs) {
          raw.write(': keep-alive\n\n');
          sinceWrite = 0;
        }
      }
    } catch (error) {
      request.log.error({ err: error, requestId: request.id }, 'events.stream_failed');
    } finally {
      const left = (open.get(principal.id) ?? 1) - 1;
      if (left <= 0) open.delete(principal.id);
      else open.set(principal.id, left);
      if (!raw.writableEnded) raw.end();
    }
    return reply;
  });
}
