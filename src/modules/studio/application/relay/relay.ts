// The model relay's use case (spec §12.6): the only door to the model provider.
// For every request, in this order: the job token is verified (so a revoked one
// fails at once), the body is checked against the allowed fields and the relay's
// own values are written over it, the job's request count and the three cost caps
// are checked, and ONLY THEN is a `pending` ledger row written and the provider
// called. The row is settled from the provider's reported cost. A request that
// stops short of the provider never reaches it: the mock provider of the tests
// sees nothing.
import type { Clock } from '../../../../kernel/clock.ts';
import { JOB_LIMITS } from '../../domain/job.ts';
import type { JobTokenClaims, JobTokenVerifier } from '../../domain/usage.ts';
import { checkCaps } from '../usage/caps.ts';
import type { CapDeps, ModelRequestCounter, ReservationLock, UsageLedger, UsageRef } from '../usage/ports.ts';
import { JobStoppedError, sharedAbortRegistry, type AbortRegistry } from './abort-registry.ts';
import { failure, kindForStatus, unauthenticated, type RelayFailure } from './errors.ts';
import {
  ProviderTransportError,
  type ProviderGateway,
  type ProviderReply,
  type ProviderRequestBody,
  type RelayConfig,
  type RelayLog,
  type RetryTuning,
} from './ports.ts';
import { abortableSleep, providerRetryWait } from './retry.ts';
import { isFailure, prepareRequest } from './request-policy.ts';
import { UsageSniffer, usageOf, type ReportedUsage } from './sse.ts';

export interface RelayDeps extends CapDeps {
  readonly verifier: JobTokenVerifier;
  readonly provider: ProviderGateway;
  readonly ledger: UsageLedger;
  readonly counter: ModelRequestCounter;
  /** Serialises check-and-reserve per account, so the caps hold under concurrency. */
  readonly lock: ReservationLock;
  readonly config: RelayConfig;
  readonly clock: Clock;
  readonly log: RelayLog;
  readonly tuning?: RetryTuning;
  readonly aborts?: AbortRegistry;
}

export type RelayResult =
  | ({ readonly kind: 'error' } & RelayFailure)
  | { readonly kind: 'json'; readonly status: 200; readonly body: unknown }
  | { readonly kind: 'stream'; readonly status: 200; readonly body: AsyncIterable<Uint8Array> };

export interface Relay {
  complete(token: string | undefined, body: unknown): Promise<RelayResult>;
  models(token: string | undefined): Promise<RelayResult>;
}

function error(f: RelayFailure): RelayResult {
  return { kind: 'error', ...f };
}

async function discard(body: AsyncIterable<Uint8Array>): Promise<void> {
  try {
    await body[Symbol.asyncIterator]().return?.();
  } catch {
    // A body that cannot be closed has nothing left to say.
  }
}

async function readAll(body: AsyncIterable<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of body) text += decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
}

export function createRelay(deps: RelayDeps): Relay {
  const aborts = deps.aborts ?? sharedAbortRegistry;
  const sleep = deps.tuning?.sleep ?? abortableSleep;
  const random = deps.tuning?.random ?? Math.random;

  async function settle(ref: UsageRef, claims: JobTokenClaims, input: Parameters<UsageLedger['settle']>[1]): Promise<void> {
    try {
      await deps.ledger.settle(ref, input);
    } catch {
      // The row stays pending and the stale sweep settles it by estimate; the request itself is not failed for it.
      deps.log(`relay.settle_failed job=${claims.jobId} entry=${ref.id}`);
    }
  }

  async function settleReported(ref: UsageRef, claims: JobTokenClaims, reported: ReportedUsage | undefined): Promise<void> {
    const providerId = reported?.providerId;
    const cost = reported?.costMicroUsd;
    await settle(ref, claims, {
      status: cost === undefined ? 'estimated' : 'settled',
      costMicroUsd: cost ?? deps.config.estimateMicroUsd,
      ...(providerId === undefined ? {} : { providerId }),
      settledAt: deps.clock.now(),
    });
  }

  /** Sends, and sends again while the provider says busy and the policy allows. */
  async function sendWithRetry(body: ProviderRequestBody, signal: AbortSignal, claims: JobTokenClaims): Promise<ProviderReply> {
    let waitedMs = 0;
    for (let sent = 1; ; sent += 1) {
      const reply = await deps.provider.send(body, signal);
      const wait = providerRetryWait({
        status: reply.status,
        sent,
        waitedMs,
        retryAfter: reply.retryAfter,
        now: deps.clock.now().getTime(),
        random: random(),
      });
      if (wait === undefined) return reply;
      deps.log(`relay.provider_busy job=${claims.jobId} status=${String(reply.status)} wait_ms=${String(wait)} sent=${String(sent)}`);
      await discard(reply.body);
      await sleep(wait, signal);
      waitedMs += wait;
    }
  }

  /** The stream is passed through untouched; the usage in its last chunk settles the row when it ends. */
  async function* passThrough(
    reply: ProviderReply,
    ref: UsageRef,
    claims: JobTokenClaims,
    done: () => void,
  ): AsyncGenerator<Uint8Array> {
    const sniffer = new UsageSniffer();
    try {
      for await (const chunk of reply.body) {
        sniffer.push(chunk);
        yield chunk;
      }
    } finally {
      // Ended, cut by the provider, cancelled by the client or aborted by a stop: the row never stays open.
      done();
      await settleReported(ref, claims, sniffer.finish());
    }
  }

  async function run(claims: JobTokenClaims, ref: UsageRef, body: ProviderRequestBody, stream: boolean): Promise<RelayResult> {
    const controller = new AbortController();
    const untrack = aborts.track(claims.jobId, controller);
    let handedOver = false;
    try {
      const reply = await sendWithRetry(body, controller.signal, claims);
      if (reply.status < 200 || reply.status >= 300) {
        const kind = kindForStatus(reply.status);
        await discard(reply.body);
        deps.log(`relay.provider_error job=${claims.jobId} status=${String(reply.status)} kind=${kind}`);
        await settle(ref, claims, { status: 'settled', costMicroUsd: 0n, errorKind: kind, settledAt: deps.clock.now() });
        return error(failure(kind));
      }
      if (stream) {
        handedOver = true;
        return { kind: 'stream', status: 200, body: passThrough(reply, ref, claims, untrack) };
      }
      const text = await readAll(reply.body);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        deps.log(`relay.provider_unreadable job=${claims.jobId}`);
        await settleReported(ref, claims, undefined);
        return error(failure('unknown', { code: 'unreadable_answer' }));
      }
      await settleReported(ref, claims, usageOf(parsed));
      return { kind: 'json', status: 200, body: parsed };
    } catch (caught) {
      if (controller.signal.aborted && controller.signal.reason instanceof JobStoppedError) {
        deps.log(`relay.job_stopped job=${claims.jobId}`);
        await settleReported(ref, claims, undefined);
        return error(failure('job_stopped'));
      }
      if (caught instanceof ProviderTransportError) {
        deps.log(`relay.transport_failed job=${claims.jobId} kind=${caught.kind}`);
        // A timeout leaves the provider's work unknown: count the estimate. A refused connection cost nothing.
        if (caught.kind === 'timeout') await settleReported(ref, claims, undefined);
        else await settle(ref, claims, { status: 'settled', costMicroUsd: 0n, errorKind: 'unavailable', settledAt: deps.clock.now() });
        return error(failure(caught.kind));
      }
      deps.log(`relay.failed job=${claims.jobId}`);
      await settleReported(ref, claims, undefined);
      return error(failure('unknown'));
    } finally {
      if (!handedOver) untrack();
    }
  }

  return {
    async complete(token, rawBody) {
      const claims = token === undefined || token === '' ? undefined : await deps.verifier.verify(token);
      if (claims === undefined) return error(unauthenticated());

      const prepared = prepareRequest(rawBody, deps.config);
      if (isFailure(prepared)) return error(prepared);

      const reserved = await deps.lock.withAccount(claims.accountId, async (): Promise<UsageRef | RelayFailure> => {
        if ((await deps.counter.countForJob(claims.storeId, claims.jobId)) >= JOB_LIMITS.maxModelRequests) {
          deps.log(`relay.request_limit job=${claims.jobId}`);
          return failure('request_limit');
        }
        const now = deps.clock.now();
        const cap = await checkCaps(deps, claims, now);
        if (cap !== undefined) {
          deps.log(`relay.cap_reached job=${claims.jobId} cap=${cap}`);
          return failure('cost_cap', { code: `${cap}_cap_reached`, cap });
        }
        return deps.ledger.open({
          storeId: claims.storeId,
          jobId: claims.jobId,
          accountId: claims.accountId,
          kind: 'model',
          estimateMicroUsd: deps.config.estimateMicroUsd,
          model: deps.config.model,
          createdAt: now,
        });
      });
      if ('status' in reserved) return error(reserved);
      return run(claims, reserved, prepared.body, prepared.stream);
    },

    async models(token) {
      const claims = token === undefined || token === '' ? undefined : await deps.verifier.verify(token);
      if (claims === undefined) return error(unauthenticated());
      return {
        kind: 'json',
        status: 200,
        body: { object: 'list', data: [{ id: deps.config.model, object: 'model', owned_by: 'relay' }] },
      };
    },
  };
}
