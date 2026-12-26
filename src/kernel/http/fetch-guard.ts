// The one guarded fetch (spec 17, SEC-5, threat G-27): every server-side request
// to an address that a user, a merchant or a provider can influence goes through
// here and nowhere else.
//
//   * https only (http only when a test option says so); no credentials in the url;
//   * the name is resolved FIRST, every answer is checked (ip-guard.ts), and one
//     refused answer refuses the name;
//   * the connection is made to an address that was checked, not to the name:
//     the transport receives the checked addresses and pins them, so a DNS
//     answer that changes between the check and the connect reaches nothing;
//   * a redirect is never followed blindly: each hop is checked from the start
//     (scheme, name, addresses), at most 3 hops, and the caller's headers do not
//     leave the host they were given for;
//   * a size cap (declared and counted), a deadline over the whole fetch, and an
//     optional list of content types, checked before the body is read.
//
// What a failure says never carries the url, an address or the network's own text.
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { addressProblem } from './ip-guard.ts';

export type FetchGuardCode =
  | 'invalid_url'
  | 'blocked_scheme'
  | 'blocked_address'
  | 'dns_failed'
  | 'too_many_redirects'
  | 'too_large'
  | 'timeout'
  | 'aborted'
  | 'content_type'
  | 'network';

const MESSAGES: Readonly<Record<FetchGuardCode, string>> = {
  invalid_url: 'The address is not a usable web address.',
  blocked_scheme: 'Only https addresses are fetched.',
  blocked_address: 'The address points inside the platform or to a reserved address.',
  dns_failed: 'The name could not be resolved.',
  too_many_redirects: 'The address redirected too many times.',
  too_large: 'The response is larger than allowed.',
  timeout: 'The server did not answer in time.',
  aborted: 'The fetch was cancelled.',
  content_type: 'The response is not of an allowed type.',
  network: 'The server could not be reached.',
};

export class FetchGuardError extends Error {
  readonly code: FetchGuardCode;

  constructor(code: FetchGuardCode) {
    super(MESSAGES[code]);
    this.name = 'FetchGuardError';
    this.code = code;
  }
}

/** Every address a name resolves to (IPv4 and IPv6). */
export type Resolver = (hostname: string) => Promise<readonly string[]>;

/** One request, to addresses that were already checked. */
export interface Hop {
  readonly url: URL;
  /** The checked addresses of the url's host. The transport connects to these and to no other. */
  readonly addresses: readonly string[];
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  /** `GET` unless the caller asked for another (m20: a provider's API is called with POST). */
  readonly method: string;
  readonly body: Uint8Array | undefined;
}

export interface HopResponse {
  readonly status: number;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: AsyncIterable<Uint8Array>;
  /** Drops the connection; the rest of the body is never read. */
  close(): void;
}

export type Transport = (hop: Hop) => Promise<HopResponse>;

export interface GuardedFetchOptions {
  /** Default 8 MiB. */
  readonly maxBytes?: number;
  /** For the whole fetch, redirects included. Default 15 seconds. */
  readonly timeoutMs?: number;
  /** Media types (no parameters) a successful response may have. Absent: any. */
  readonly allowedContentTypes?: readonly string[];
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  /** Default `GET`. A request with another method is never redirected: the answer to its first hop is the answer. */
  readonly method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** The body of a POST or PUT. */
  readonly body?: Uint8Array;
  /** Keep the body of a refused (not 2xx) answer, up to a small cap: a provider says why it refused in it. Default: dropped. */
  readonly keepErrorBody?: boolean;
}

export interface GuardedResponse {
  readonly status: number;
  /** 2xx. */
  readonly ok: boolean;
  /** Where the fetch ended, after redirects. */
  readonly url: string;
  /** The media type without parameters, lower case. */
  readonly contentType: string | undefined;
  /** The whole body; empty when the status is not a success (unless `keepErrorBody` was asked). */
  readonly bytes: Uint8Array;
}

export type GuardedFetch = (url: string | URL, options?: GuardedFetchOptions) => Promise<GuardedResponse>;

export interface FetchGuardConfig {
  readonly resolve?: Resolver;
  readonly transport?: Transport;
  /** TESTS ONLY: let http addresses through. */
  readonly allowHttp?: boolean;
  /** TESTS ONLY: addresses that are let through although their range is refused (a local server). */
  readonly allowedAddresses?: ReadonlySet<string>;
}

const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

const systemResolver: Resolver = async (hostname) => (await dnsLookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

function flatten(headers: IncomingHttpHeaders): Record<string, string | undefined> {
  const flat: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(headers)) flat[name] = Array.isArray(value) ? value.join(', ') : value;
  return flat;
}

/** The real transport: node's http and https, connecting only to the addresses it was given. */
const nodeTransport: Transport = (hop) =>
  new Promise<HopResponse>((resolve, reject) => {
    const secure = hop.url.protocol === 'https:';
    const host = hop.url.hostname.replace(/^\[|\]$/gu, '');
    // The lookup the socket uses answers with the checked addresses, whatever name it was asked for.
    const lookup: LookupFunction = (_name, options, callback) => {
      const answers = hop.addresses.map((address) => ({ address, family: isIP(address) }));
      const first = answers[0];
      if (first === undefined) callback(new Error('no address'), '', 0);
      else if (options.all === true) callback(null, answers);
      else callback(null, first.address, first.family);
    };
    const send = secure ? httpsRequest : httpRequest;
    const outgoing = send(
      {
        host,
        port: hop.url.port === '' ? undefined : Number(hop.url.port),
        path: `${hop.url.pathname}${hop.url.search}`,
        method: hop.method,
        headers: hop.headers,
        lookup,
        agent: false,
        signal: hop.signal,
        ...(secure && isIP(host) === 0 ? { servername: host } : {}),
      },
      (incoming) => {
        resolve({
          status: incoming.statusCode ?? 0,
          headers: flatten(incoming.headers),
          body: incoming,
          close: () => {
            incoming.destroy();
          },
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end(hop.body === undefined ? undefined : Buffer.from(hop.body));
  });

/** The promise, or a rejection the moment the signal aborts (a resolver or a transport may not look at it). */
function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error('failed'));
      },
    );
  });
}

function mediaType(value: string | undefined): string | undefined {
  const type = value?.split(';', 1)[0]?.trim().toLowerCase();
  return type === undefined || type === '' ? undefined : type;
}

function parseUrl(input: string | URL): URL {
  try {
    return new URL(input);
  } catch {
    throw new FetchGuardError('invalid_url');
  }
}

async function readCapped(response: HopResponse, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = response.headers['content-length'];
  if (declared !== undefined && /^\d+$/u.test(declared) && Number(declared) > maxBytes) {
    response.close();
    throw new FetchGuardError('too_large');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reading = (async (): Promise<void> => {
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new FetchGuardError('too_large');
      chunks.push(chunk);
    }
  })();
  try {
    await until(reading, signal);
  } catch (error) {
    response.close();
    reading.catch(() => undefined);
    if (error instanceof FetchGuardError) throw error;
    throw new FetchGuardError(signal.aborted ? 'timeout' : 'network');
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export function createGuardedFetch(config: FetchGuardConfig = {}): GuardedFetch {
  const resolve = config.resolve ?? systemResolver;
  const transport = config.transport ?? nodeTransport;
  const exceptions = config.allowedAddresses ?? new Set<string>();

  function checkUrl(url: URL): void {
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && config.allowHttp === true)) throw new FetchGuardError('blocked_scheme');
    if (url.username !== '' || url.password !== '' || url.hostname === '') throw new FetchGuardError('invalid_url');
  }

  /** The addresses of the url's host, every one of them checked. */
  async function checkedAddresses(url: URL, signal: AbortSignal, why: () => FetchGuardCode): Promise<readonly string[]> {
    const literal = url.hostname.replace(/^\[|\]$/gu, '');
    let addresses: readonly string[];
    if (isIP(literal) !== 0) {
      addresses = [literal];
    } else {
      try {
        addresses = await until(resolve(literal), signal);
      } catch {
        throw new FetchGuardError(signal.aborted ? why() : 'dns_failed');
      }
    }
    if (addresses.length === 0) throw new FetchGuardError('dns_failed');
    for (const address of addresses) {
      if (addressProblem(address) !== undefined && !exceptions.has(address)) throw new FetchGuardError('blocked_address');
    }
    return addresses;
  }

  return async (input, options = {}) => {
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const signal = options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]);
    // Why the signal fired decides what the caller is told.
    const why = (): FetchGuardCode => (options.signal?.aborted === true ? 'aborted' : 'timeout');

    const method = options.method ?? 'GET';
    let url = parseUrl(input);
    let headers: Readonly<Record<string, string>> = options.headers ?? {};
    try {
      for (let hop = 0; ; hop += 1) {
        checkUrl(url);
        const addresses = await checkedAddresses(url, signal, why);
        let response: HopResponse;
        try {
          response = await until(transport({ url, addresses, headers, signal, method, body: options.body }), signal);
        } catch {
          throw new FetchGuardError(signal.aborted ? why() : 'network');
        }

        const location = response.headers['location'];
        if (method === 'GET' && REDIRECT_STATUSES.has(response.status) && location !== undefined) {
          response.close();
          if (hop >= MAX_REDIRECTS) throw new FetchGuardError('too_many_redirects');
          let next: URL;
          try {
            next = new URL(location, url);
          } catch {
            throw new FetchGuardError('invalid_url');
          }
          // What the caller sent was for the host it named; another host gets nothing of it.
          if (next.origin !== url.origin) headers = {};
          url = next;
          continue;
        }

        const ok = response.status >= 200 && response.status < 300;
        const contentType = mediaType(response.headers['content-type']);
        if (!ok) {
          if (options.keepErrorBody !== true) {
            response.close();
            return { status: response.status, ok, url: url.href, contentType, bytes: new Uint8Array() };
          }
          return { status: response.status, ok, url: url.href, contentType, bytes: await readCapped(response, Math.min(maxBytes, 64 * 1024), signal) };
        }
        if (options.allowedContentTypes !== undefined && (contentType === undefined || !options.allowedContentTypes.includes(contentType))) {
          response.close();
          throw new FetchGuardError('content_type');
        }
        const bytes = await readCapped(response, maxBytes, signal);
        return { status: response.status, ok, url: url.href, contentType, bytes };
      }
    } catch (error) {
      if (error instanceof FetchGuardError) throw error;
      throw new FetchGuardError(signal.aborted ? why() : 'network');
    }
  };
}

/** The guard as the application runs it: the system's DNS, node's transport, no exceptions. */
export const guardedFetch: GuardedFetch = createGuardedFetch();
