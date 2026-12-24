// The one way the program calls an outside provider (spec 18.1, SCL-15): mail, the model, pictures, the sandboxes.
//
//   - Never inside a database transaction: a provider that is slow would hold a connection and its locks for as long as
//     it likes. The call refuses to run when the async context is inside withStore or withPlatform (kernel/db), so the
//     rule is a fact of the code and not a habit. Work that needs a provider goes through the outbox: the transaction
//     writes the intent, and a worker calls the provider after the commit.
//   - A deadline for every call. The provider's own limit is passed by whoever knows it (5 seconds by default; a model
//     stream or a picture takes longer, and says so). The deadline covers the time until the call settles: a stream
//     that was handed back is the caller's to cancel, and is not cut when the deadline would have passed.
//   - A breaker per provider NAME (not per client): 5 failures in a row open it for a minute, and then one trial call is
//     let through; its success closes the breaker, its failure opens it for another minute.
//   - A metric (OBS-2) and one log line (provider, outcome, duration, trace id) per call; never an address or a message.
import { systemClock, type Clock } from '../clock.ts';
import { insideTransaction } from '../db/index.ts';
import { AppError } from '../errors.ts';
import type { Metrics } from '../observability/metrics.ts';
import { currentTraceId } from '../request-scope.ts';

export const DEFAULT_PROVIDER_TIMEOUT_MS = 5_000;
export const BREAKER_FAILURES = 5;
export const BREAKER_OPEN_MS = 60_000;

export class ProviderTimeoutError extends Error {
  readonly provider: string;
  constructor(provider: string) {
    super(`provider ${provider} did not answer in time`);
    this.name = 'ProviderTimeoutError';
    this.provider = provider;
  }
}

export class ProviderCircuitOpenError extends Error {
  readonly provider: string;
  constructor(provider: string) {
    super(`provider ${provider} is failing: calls are paused for a minute`);
    this.name = 'ProviderCircuitOpenError';
    this.provider = provider;
  }
}

export interface ProviderPolicy {
  /** The longest the call may take to settle, in milliseconds. The provider's documented limit when it is longer than 5 seconds. */
  readonly timeoutMs: number;
  /** Whether an error says the provider is unwell (default: every error). A refusal of a bad request is not. */
  readonly countsAsFailure?: (error: unknown) => boolean;
}

export interface CallOptions<T = unknown> {
  /** The caller's own stop: when it fires the call ends, and that is not a failure of the provider. */
  readonly signal?: AbortSignal;
  /** For an answer that is not an error but says the provider is unwell (an HTTP 5xx): it counts toward the breaker. */
  readonly unwell?: (result: T) => boolean;
}

export interface ProviderClient {
  /** Runs `call`. Its signal fires at the deadline or when the caller's signal does. */
  call<T>(call: (signal: AbortSignal) => Promise<T>, options?: CallOptions<T>): Promise<T>;
}

export interface ProviderCalls {
  client(provider: string, policy: ProviderPolicy): ProviderClient;
}

export interface ProviderCallsDeps {
  readonly clock?: Clock;
  readonly metrics?: Pick<Metrics, 'providerCall'>;
  readonly log?: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

interface Breaker {
  failures: number;
  openedAt: number | undefined;
  trialRunning: boolean;
}

type Outcome = 'ok' | 'error' | 'timeout' | 'circuit_open';

export function createProviderCalls(deps: ProviderCallsDeps = {}): ProviderCalls {
  const clock = deps.clock ?? systemClock;
  const breakers = new Map<string, Breaker>();

  function breakerOf(provider: string): Breaker {
    let breaker = breakers.get(provider);
    if (breaker === undefined) {
      breaker = { failures: 0, openedAt: undefined, trialRunning: false };
      breakers.set(provider, breaker);
    }
    return breaker;
  }

  /** Whether a call may go: the breaker is closed, or a minute has passed and no trial is running. */
  function admit(breaker: Breaker): boolean {
    if (breaker.openedAt === undefined) return true;
    if (breaker.trialRunning || clock.now().getTime() - breaker.openedAt < BREAKER_OPEN_MS) return false;
    breaker.trialRunning = true;
    return true;
  }

  function settle(breaker: Breaker, failed: boolean | undefined): void {
    const wasTrial = breaker.trialRunning;
    breaker.trialRunning = false;
    if (failed === undefined) return;
    if (!failed) {
      breaker.failures = 0;
      breaker.openedAt = undefined;
      return;
    }
    breaker.failures += 1;
    if (wasTrial || breaker.failures >= BREAKER_FAILURES) breaker.openedAt = clock.now().getTime();
  }

  function report(provider: string, outcome: Outcome, startedAt: number): void {
    const elapsedMs = performance.now() - startedAt;
    deps.metrics?.providerCall({ provider, outcome, seconds: elapsedMs / 1000 });
    deps.log?.('provider.call', { provider, outcome, duration_ms: Math.round(elapsedMs), ...(currentTraceId() === undefined ? {} : { trace_id: currentTraceId() }) });
  }

  return {
    client(provider, policy) {
      const countsAsFailure = policy.countsAsFailure ?? (() => true);
      return {
        async call<T>(call: (signal: AbortSignal) => Promise<T>, options: CallOptions<T> = {}): Promise<T> {
          if (insideTransaction()) throw new AppError('internal', 'providers.inside_transaction', { details: { provider } });
          options.signal?.throwIfAborted();
          const startedAt = performance.now();
          const breaker = breakerOf(provider);
          if (!admit(breaker)) {
            report(provider, 'circuit_open', startedAt);
            throw new ProviderCircuitOpenError(provider);
          }
          const deadline = new AbortController();
          const timer = setTimeout(() => deadline.abort(new ProviderTimeoutError(provider)), policy.timeoutMs);
          const signal = options.signal === undefined ? deadline.signal : AbortSignal.any([deadline.signal, options.signal]);
          try {
            const result = await Promise.race([call(signal), timeoutOf(deadline.signal)]);
            const unwell = options.unwell?.(result) === true;
            settle(breaker, unwell);
            report(provider, unwell ? 'error' : 'ok', startedAt);
            return result;
          } catch (error) {
            if (deadline.signal.aborted) {
              settle(breaker, true);
              report(provider, 'timeout', startedAt);
              throw new ProviderTimeoutError(provider);
            }
            // The caller stopping the call says nothing about the provider's health.
            const callerStopped = options.signal?.aborted === true;
            settle(breaker, callerStopped ? undefined : countsAsFailure(error));
            report(provider, 'error', startedAt);
            throw error;
          } finally {
            clearTimeout(timer);
          }
        },
      };
    },
  };
}

/** A promise that rejects when the deadline fires, for a call that ignores its signal. */
function timeoutOf(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason instanceof Error ? signal.reason : new Error('deadline')), { once: true });
  });
}
