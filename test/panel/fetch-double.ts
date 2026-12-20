// A fetch that records what the panel's client sent and answers from a queue.
export interface Sent {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface FetchDouble {
  readonly fetch: typeof fetch;
  readonly sent: Sent[];
  /** The next answer: a status and a JSON body (undefined for none), or a text body. */
  answer(status: number, body?: unknown, options?: { readonly text?: string }): void;
  /** The next call fails the way a lost connection does. */
  fail(): void;
}

export function fetchDouble(): FetchDouble {
  const sent: Sent[] = [];
  const queue: (() => Response)[] = [];
  const double: typeof fetch = (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const body: unknown = init?.body instanceof Uint8Array || init?.body instanceof Blob ? init.body : typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    sent.push({ url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, method: init?.method ?? 'GET', headers, body });
    const next = queue.shift();
    if (next === undefined) return Promise.reject(new Error('no answer queued'));
    try {
      return Promise.resolve(next());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('failed'));
    }
  };
  return {
    fetch: double,
    sent,
    answer(status, body, options = {}) {
      queue.push(() => {
        if (status === 204) return new Response(null, { status });
        if (options.text !== undefined) return new Response(options.text, { status, headers: { 'content-type': 'text/html' } });
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      });
    },
    fail() {
      queue.push(() => {
        throw new TypeError('Failed to fetch');
      });
    },
  };
}
