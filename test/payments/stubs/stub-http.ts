// A provider's server, in memory: the transport the guarded fetch connects through, answering from a handler that speaks the
// provider's documented API. Everything goes through the real guarded fetch and the real app client (names resolved and checked,
// https only, the host list of the manifest); only the wire is replaced.
import { createGuardedFetch, type GuardedFetch, type Hop, type HopResponse, type Transport } from '../../../src/kernel/http/fetch-guard.ts';
import { createAppHttp, type AppHttp } from '../../../src/kernel/providers/app-http.ts';
import { createProviderCalls } from '../../../src/kernel/providers/provider-calls.ts';

export interface StubRequest {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly json: unknown;
}

export interface StubAnswer {
  readonly status: number;
  readonly json?: unknown;
}

export type StubHandler = (request: StubRequest) => StubAnswer;

export interface StubServer {
  readonly fetch: GuardedFetch;
  /** Every request it received, in order. */
  readonly requests: StubRequest[];
  /** Makes the next requests fail like a server that is down (a connection error), `times` times. */
  failNext(times: number): void;
  http(hosts: readonly string[], provider?: string): AppHttp;
}

export function stubServer(handler: StubHandler): StubServer {
  const requests: StubRequest[] = [];
  let failures = 0;
  const transport: Transport = (hop: Hop) => {
    let json: unknown;
    if (hop.body !== undefined && hop.body.byteLength > 0) json = JSON.parse(new TextDecoder().decode(hop.body));
    const request: StubRequest = { method: hop.method, host: hop.url.hostname, path: `${hop.url.pathname}${hop.url.search}`, headers: { ...hop.headers }, json };
    requests.push(request);
    if (failures > 0) {
      failures -= 1;
      return Promise.reject(new Error('connection refused'));
    }
    const answer = handler(request);
    const bytes = answer.json === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(answer.json));
    async function* body(): AsyncGenerator<Uint8Array> {
      await Promise.resolve();
      if (bytes.byteLength > 0) yield bytes;
    }
    const response: HopResponse = { status: answer.status, headers: { 'content-type': 'application/json', 'content-length': String(bytes.byteLength) }, body: body(), close: () => undefined };
    return Promise.resolve(response);
  };
  // Provider hosts resolve to a documentation address the guard would refuse; the test says this one is fine.
  const fetch = createGuardedFetch({ resolve: () => Promise.resolve(['198.51.100.7']), transport, allowedAddresses: new Set(['198.51.100.7']) });
  return {
    fetch,
    requests,
    failNext(times) {
      failures = times;
    },
    http: (hosts, provider = 'stub') => createAppHttp({ fetch, calls: createProviderCalls() }, provider, hosts),
  };
}

/** Narrows a parsed JSON body to a plain object; anything else reads as empty. */
export function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}
