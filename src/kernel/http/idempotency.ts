// `Idempotency-Key` on every request that changes something (spec 18.1, SCL-16). A client that did not get an answer (a
// dropped connection, a timeout) sends the same request again with the same key, and the program runs it once:
//   - the first request with a key claims it, runs, and its answer is kept for 24 hours;
//   - the same request again gets that answer, byte for byte, with `Idempotent-Replayed: true`;
//   - the same key with another method, path, query or body is refused (422): it is a client's mistake, not a retry;
//   - the same request while the first still runs is answered 409 and not run: the client asks again a moment later.
// A request with no key behaves as it always did. (The shopper's checkout page keeps its own order key, on the storefront's
// listener, which this does not touch.) An answer is kept under who asked (an actor, an account, or for a visitor
// a hash of the address), so one caller can never be handed another's answer; and it is not kept when it was a failure of
// ours (5xx: the retry should run) or carried a cookie (a session is never stored).
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../errors.ts';
import { identities } from './auth-hook.ts';

export const IDEMPOTENCY_TTL_MS = 24 * 3_600_000;
/** A claim whose request never finished (the process died) can be taken over after this long. */
export const CLAIM_STALE_MS = 2 * 60_000;
/** The answers kept are small: a larger one is simply not kept, and the retry runs again. */
const MAX_ANSWER_BYTES = 256 * 1024;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const KEY = /^[\x21-\x7e]{1,255}$/u;
/** The scope of a request with no store: the all-zero id the other platform tables use. */
export const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';

export interface IdempotencyScope {
  readonly storeId: string;
  /** Who asked: `actor:<id>`, `principal:<id>` or `ip:<hash>`. */
  readonly caller: string;
  readonly key: string;
}

export interface KeptAnswer {
  readonly status: number;
  readonly contentType: string | undefined;
  readonly body: Buffer;
}

export type Claim =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'replay'; readonly answer: KeptAnswer }
  | { readonly kind: 'busy' }
  | { readonly kind: 'mismatch' };

export interface IdempotencyStore {
  /** Takes the key for a request with this fingerprint, or says what stands in the way. */
  claim(scope: IdempotencyScope, fingerprint: string): Promise<Claim>;
  /** Keeps the answer of the request that holds the claim. */
  finish(scope: IdempotencyScope, answer: KeptAnswer): Promise<void>;
  /** Gives the claim up: the request failed in a way that should be tried again. */
  release(scope: IdempotencyScope): Promise<void>;
  /** Deletes what has expired, in every store; returns how many rows went. */
  sweep(): Promise<number>;
}

interface Pending {
  readonly scope: IdempotencyScope;
  replayed: boolean;
}

function bodyBytes(body: unknown): Buffer | string {
  if (body === undefined || body === null) return '';
  if (Buffer.isBuffer(body) || typeof body === 'string') return body;
  return JSON.stringify(body);
}

function fingerprintOf(request: FastifyRequest): string {
  const hash = createHash('sha256');
  hash.update(`${request.method}\n${request.url}\n${request.headers['content-type'] ?? ''}\n`);
  hash.update(bodyBytes(request.body));
  return hash.digest('hex');
}

function scopeOf(request: FastifyRequest, key: string): IdempotencyScope {
  const identity = identities.get(request);
  if (identity?.actor !== undefined) return { storeId: identity.actor.storeId, caller: `actor:${identity.actor.id}`, key };
  if (identity?.principal !== undefined) return { storeId: PLATFORM_SCOPE, caller: `principal:${identity.principal.id}`, key };
  return { storeId: PLATFORM_SCOPE, caller: `ip:${createHash('sha256').update(request.ip).digest('hex').slice(0, 32)}`, key };
}

function keptAnswer(reply: FastifyReply, payload: unknown): KeptAnswer | undefined {
  if (reply.hasHeader('set-cookie') || (typeof payload !== 'string' && !Buffer.isBuffer(payload))) return undefined;
  const body = Buffer.from(payload);
  if (body.length > MAX_ANSWER_BYTES) return undefined;
  const type = reply.getHeader('content-type');
  return { status: reply.statusCode, contentType: typeof type === 'string' ? type : undefined, body };
}

export interface IdempotencyDeps {
  readonly store: IdempotencyStore;
  /** Told when the answer could not be kept: the request itself is not failed by it. */
  readonly warn: (request: FastifyRequest, event: string, error: unknown) => void;
}

export function installIdempotency(app: FastifyInstance, deps: IdempotencyDeps): void {
  const pending = new WeakMap<FastifyRequest, Pending>();

  // After the body is read and the caller is known: the fingerprint needs the one and the scope the other.
  app.addHook('preHandler', async (request, reply) => {
    const header = request.headers['idempotency-key'];
    if (header === undefined || !MUTATING.has(request.method)) return;
    if (typeof header !== 'string' || !KEY.test(header)) throw new AppError('invalid', 'idempotency.key_invalid');

    const scope = scopeOf(request, header);
    const claim = await deps.store.claim(scope, fingerprintOf(request));
    switch (claim.kind) {
      case 'mismatch':
        throw new AppError('unprocessable', 'idempotency.key_reused');
      case 'busy':
        throw new AppError('conflict', 'idempotency.in_progress');
      case 'fresh':
        pending.set(request, { scope, replayed: false });
        return;
      case 'replay':
        pending.set(request, { scope, replayed: true });
        if (claim.answer.contentType !== undefined) reply.header('content-type', claim.answer.contentType);
        await reply.code(claim.answer.status).header('idempotent-replayed', 'true').send(claim.answer.body);
        return;
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    const mine = pending.get(request);
    if (mine === undefined || mine.replayed) return payload;
    pending.delete(request);
    try {
      const answer = reply.statusCode >= 500 ? undefined : keptAnswer(reply, payload);
      if (answer === undefined) await deps.store.release(mine.scope);
      else await deps.store.finish(mine.scope, answer);
    } catch (error) {
      deps.warn(request, 'idempotency.keep_failed', error);
    }
    return payload;
  });
}
