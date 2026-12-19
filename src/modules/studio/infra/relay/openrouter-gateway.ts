// The provider gateway: the one place that holds the provider key. It sends the
// relay's already-sanitised request to an OpenAI-compatible endpoint (OpenRouter)
// and hands back the answer as a stream of bytes. The key goes into one header
// and nowhere else: not into a URL, a log line, an error message or a thrown
// value (errors here carry only a fixed kind).
import { ProviderTransportError, type ProviderGateway, type ProviderReply } from '../../application/relay/index.ts';

export interface OpenRouterConfig {
  /** e.g. https://openrouter.ai/api/v1, without a trailing slash. */
  readonly baseUrl: string;
  readonly apiKey: string;
  /** Until the response headers arrive; a stream, once started, runs as long as it likes. */
  readonly connectTimeoutMs: number;
  readonly fetch?: typeof fetch;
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
  return {
    async send(body, signal) {
      const connect = new AbortController();
      const timer = setTimeout(() => connect.abort(new ProviderTransportError('timeout')), config.connectTimeoutMs);
      const both = AbortSignal.any([signal, connect.signal]);
      let response: Response;
      try {
        response = await doFetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify(body),
          // The stream is the relay's to cancel; the connect timer only guards the wait for headers.
          signal: both,
        });
      } catch {
        // The caller's abort wins (its reason is the stop); the connect timer is a timeout; anything else is unreachable.
        if (signal.aborted) throw signal.reason;
        throw new ProviderTransportError(connect.signal.aborted ? 'timeout' : 'unavailable');
      } finally {
        clearTimeout(timer);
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
