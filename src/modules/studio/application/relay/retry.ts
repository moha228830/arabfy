// Ported from nobel src/platform/providerRetry.ts (main 540d4b99): on 429 or 503
// the relay waits and sends the same request again, up to 3 sends in all and
// never more than 25 seconds of waiting, honouring Retry-After. A refusal is
// repeated; nothing else is (a 400 would only fail again), and nothing is
// repeated after the first byte of an answer.

export const PROVIDER_RETRY = { attempts: 3, budgetMs: 25_000, firstWaitMs: 2_000, jitter: 0.25 } as const;

const BUSY: ReadonlySet<number> = new Set([429, 503]);

/** `Retry-After` in milliseconds: delta-seconds or an HTTP date; undefined when absent or unreadable. */
export function retryAfterMs(header: string | undefined, now: number): number | undefined {
  if (header === undefined) return undefined;
  const text = header.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  // An HTTP date names its zone; a bare number that is not delta-seconds is not one.
  const at = /GMT$/i.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

export interface RetryInput {
  readonly status: number;
  /** How many times the request has gone out. */
  readonly sent: number;
  /** What the earlier waits already took. */
  readonly waitedMs: number;
  readonly retryAfter: string | undefined;
  readonly now: number;
  /** In [0, 1): stretches the wait so every request refused in one second does not return in one second. */
  readonly random: number;
}

/** How long to wait before sending again, or undefined to hand the refusal over. A wait past the budget is not started. */
export function providerRetryWait(input: RetryInput): number | undefined {
  if (!BUSY.has(input.status) || input.sent >= PROVIDER_RETRY.attempts) return undefined;
  const base = retryAfterMs(input.retryAfter, input.now) ?? PROVIDER_RETRY.firstWaitMs * 2 ** (input.sent - 1);
  const wait = Math.round(base * (1 + PROVIDER_RETRY.jitter * input.random));
  return input.waitedMs + wait > PROVIDER_RETRY.budgetMs ? undefined : wait;
}

/** A wait the abort ends at once, by rejecting with the abort's reason. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}
