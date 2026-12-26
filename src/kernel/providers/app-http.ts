// The only way an app reaches the outside (spec 18.4, APP-8). An app is handed one `AppHttp` for its own manifest: it can
// call the addresses its manifest names and no others, over https, through the guarded fetch (names resolved and checked,
// connection pinned to a checked address, a size cap and a deadline) and the provider client of the kernel (a deadline for
// the call and a breaker per app). It never runs inside a database transaction (the provider client refuses).
// What a failure says never carries the address, a header or a body: those can hold a key.
import type { GuardedFetch } from '../http/fetch-guard.ts';
import { AppError } from '../errors.ts';
import type { ProviderCalls } from './provider-calls.ts';

export interface AppRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Absolute, https, on one of the manifest's hosts. */
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Sent as JSON. */
  readonly json?: unknown;
}

export interface AppResponse {
  readonly status: number;
  readonly ok: boolean;
  /** The body read as JSON; undefined when it is not JSON or is empty. */
  readonly json: unknown;
}

export interface AppHttp {
  request(request: AppRequest): Promise<AppResponse>;
}

export interface AppHttpDeps {
  readonly fetch: GuardedFetch;
  readonly calls: ProviderCalls;
  /** The longest one call may take. Default 10 seconds (a gateway's API answers in about one). */
  readonly timeoutMs?: number;
}

const MAX_BYTES = 256 * 1024;

function readJson(bytes: Uint8Array): unknown {
  if (bytes.byteLength === 0) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

/** The client of one app: `provider` names its breaker, `hosts` are the only hosts it may call. */
export function createAppHttp(deps: AppHttpDeps, provider: string, hosts: readonly string[]): AppHttp {
  const client = deps.calls.client(`app:${provider}`, { timeoutMs: deps.timeoutMs ?? 10_000 });
  return {
    async request(request) {
      let url: URL;
      try {
        url = new URL(request.url);
      } catch {
        throw new AppError('internal', 'apps.outbound_refused');
      }
      // The host is compared whole: `api.example.com.evil.test` and `evil.test/api.example.com` are not `api.example.com`.
      if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username !== '' || url.password !== '') throw new AppError('internal', 'apps.outbound_refused');
      const body = request.json === undefined ? undefined : new TextEncoder().encode(JSON.stringify(request.json));
      const headers = { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...request.headers };
      const answer = await client.call(
        (signal) => deps.fetch(url, { method: request.method, headers, ...(body === undefined ? {} : { body }), signal, maxBytes: MAX_BYTES, keepErrorBody: true, timeoutMs: deps.timeoutMs ?? 10_000 }),
        { unwell: (r) => r.status >= 500 },
      );
      return { status: answer.status, ok: answer.ok, json: readJson(answer.bytes) };
    },
  };
}
