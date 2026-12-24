// The provider gateway: the one place that holds the provider key. It sends the
// relay's already-sanitised request to an OpenAI-compatible endpoint (OpenRouter)
// and hands back the answer as a stream of bytes. The key goes into one header
// and nowhere else: not into a URL, a log line, an error message or a thrown
// value (errors here carry only a fixed kind).
import { createProviderCalls, ProviderTimeoutError, type ProviderCalls } from '../../../../kernel/providers/provider-calls.ts';
import { ProviderTransportError, type ProviderGateway, type ProviderReply } from '../../application/relay/index.ts';

export interface OpenRouterConfig {
  /** e.g. https://openrouter.ai/api/v1, without a trailing slash. */
  readonly baseUrl: string;
  readonly apiKey: string;
  /** Until the response headers arrive (a model may think for a while before it answers: its documented limit, not 5 seconds); a stream, once started, runs as long as it likes. */
  readonly connectTimeoutMs: number;
  readonly fetch?: typeof fetch;
  /** The breaker and the metrics of the provider calls. Absent: a private set, with no metrics. */
  readonly providers?: ProviderCalls;
}

async function* chunksOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function* empty(): AsyncGenerator<Uint8Array> {
  // An answer with no body.
}

export function createOpenRouterGateway(config: OpenRouterConfig): ProviderGateway {
  const doFetch = config.fetch ?? fetch;
  const url = `${config.baseUrl.replace(/\/+$/u, '')}/chat/completions`;
  const client = (config.providers ?? createProviderCalls()).client('model', { timeoutMs: config.connectTimeoutMs });
  return {
    async send(body, signal) {
      let response: Response;
      try {
        // The deadline covers the wait for headers only: once the answer is here its stream is the relay's to cancel.
        response = await client.call(
          (deadline) =>
            doFetch(url, {
              method: 'POST',
              headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
              body: JSON.stringify(body),
              signal: deadline,
            }),
          { signal, unwell: (answer) => answer.status >= 500 },
        );
      } catch (error) {
        // The caller's abort wins (its reason is the stop); the deadline is a timeout; anything else is unreachable.
        if (signal.aborted) throw signal.reason;
        throw new ProviderTransportError(error instanceof ProviderTimeoutError ? 'timeout' : 'unavailable');
      }
      const reply: ProviderReply = {
        status: response.status,
        retryAfter: response.headers.get('retry-after') ?? undefined,
        body: response.body === null ? empty() : chunksOf(response.body),
      };
      return reply;
    },
  };
}
