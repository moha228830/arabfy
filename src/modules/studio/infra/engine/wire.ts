// The one file that speaks DeepSeek Harness's wire.
//
// Moved from nobel src/engines/dsh/wire.ts at 540d4b99. Changed: the endpoint
// is a plain URL (a workshop's `urlFor`, no sandbox door headers), and
// responses are read with type guards instead of casts.
//
// dsh's web server is the harness's own browser backend: an RPC surface at
// `POST /api/<namespace>/<method>` and a multiplexed stream socket at
// `/api/remote.mux`, behind a launch-token to cookie login and a Host fence. It
// is an internal contract of the pinned release (pin.ts), so everything that
// knows its shape lives here and a version bump has one file to re-read.
// Neither `Origin` nor `Sec-Fetch-Site` is sent: dsh admits a request that
// carries neither and refuses a cross-site one.
import { randomUUID } from 'node:crypto';
import { isRecord, recordOf, textOf } from './json.ts';
import { openNodeWebSocket } from './node-websocket.ts';

export const DSH_MUX_PATH = '/api/remote.mux';
export const DSH_EVENTS_ENDPOINT = '$events';
export const DSH_EVENTS_RESULT_ENDPOINT = '$events/result';

const DEFAULT_TIMEOUT_MS = 60_000;

export class DshRpcError extends Error {
  readonly endpoint: string;
  readonly code: string;
  constructor(endpoint: string, code: string, message: string) {
    super(`dsh ${endpoint}: ${code} - ${message}`);
    this.endpoint = endpoint;
    this.code = code;
  }
}

export interface DshStreamHandlers {
  readonly item: (value: unknown) => void;
  readonly end?: () => void;
  readonly error?: (failure: { readonly code: string; readonly message: string }) => void;
}

/** What a session needs of a socket; the real one is `DshSocket`, tests supply their own. */
export interface DshSocketApi {
  ready(): Promise<void>;
  onClose(listener: (reason: string) => void): void;
  open(endpoint: string, args: Record<string, unknown>, handlers: DshStreamHandlers): Promise<string>;
  cancel(streamId: string): void;
  close(): void;
}

/** What a session needs of the wire; the real one is `DshWire`. */
export interface DshWireApi {
  /** The method's result, as dsh sent it: callers narrow it. */
  call(endpoint: string, args: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  socket(): DshSocketApi;
}

export class DshWire implements DshWireApi {
  private readonly base: string;
  private readonly cookie: string;
  private readonly fetchImpl: typeof fetch;
  private readonly extra: Readonly<Record<string, string>>;

  private constructor(base: string, cookie: string, fetchImpl: typeof fetch, extra: Readonly<Record<string, string>>) {
    this.base = base;
    this.cookie = cookie;
    this.fetchImpl = fetchImpl;
    this.extra = extra;
  }

  /** `GET /?token=` answers 303 with the auth cookie, bound to the Host the login was made on. */
  static async login(baseUrl: string, token: string, fetchImpl: typeof fetch = fetch, extra: Readonly<Record<string, string>> = {}): Promise<DshWire> {
    const url = new URL('/', baseUrl);
    url.searchParams.set('token', token);
    const response = await fetchImpl(url, { redirect: 'manual', headers: { ...extra }, signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS) });
    await response.body?.cancel();
    const cookie = response.headers
      .getSetCookie()
      .map((line) => line.split(';', 1)[0]?.trim() ?? '')
      .filter((pair) => pair.startsWith('dsh-auth-'))
      .join('; ');
    if (cookie === '') throw new DshRpcError('login', `http-${String(response.status)}`, 'no auth cookie was issued');
    return new DshWire(baseUrl, cookie, fetchImpl, extra);
  }

  /** One RPC. `args` are the method's parameters by name. */
  async call(endpoint: string, args: Record<string, unknown>, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<unknown> {
    const response = await this.fetchImpl(new URL(`/api/${endpoint}`, this.base), {
      method: 'POST',
      headers: { ...this.extra, cookie: this.cookie, 'content-type': 'application/json' },
      body: JSON.stringify(rpcRequest(randomUUID(), endpoint, args)),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return readRpcResponse(endpoint, response.status, await response.text());
  }

  socket(): DshSocket {
    const url = new URL(DSH_MUX_PATH, this.base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return new DshSocket(url.toString(), { ...this.extra, cookie: this.cookie });
  }
}

export function rpcRequest(rpcId: string, endpoint: string, args: Record<string, unknown>): unknown {
  return { type: 'client-request', rpcId, method: endpoint, payload: { args } };
}

export function readRpcResponse(endpoint: string, status: number, text: string): unknown {
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw new DshRpcError(endpoint, `http-${String(status)}`, text.slice(0, 200) || 'empty body');
  }
  const result = recordOf(recordOf(envelope)['result']);
  if (result['ok'] === true) return result['value'];
  const error = result['ok'] === false ? recordOf(result['error']) : {};
  throw new DshRpcError(endpoint, textOf(error['code']) ?? `http-${String(status)}`, textOf(error['message']) ?? text.slice(0, 200));
}

/**
 * The multiplexed stream socket. Streams are opened by id and answered with
 * `item` / `end` / `error` frames carrying the same id; dsh pings every two
 * seconds, which Node's WebSocket answers on its own.
 */
export class DshSocket implements DshSocketApi {
  private readonly socket: WebSocket;
  private readonly streams = new Map<string, DshStreamHandlers>();
  private readonly opened: Promise<void>;
  private closeListeners: ((reason: string) => void)[] = [];

  constructor(url: string, headers: Readonly<Record<string, string>>) {
    this.socket = openNodeWebSocket(url, { headers });
    this.opened = new Promise((resolve, reject) => {
      this.socket.addEventListener('open', () => { resolve(); }, { once: true });
      this.socket.addEventListener('error', () => { reject(new Error('dsh stream socket failed to open')); }, { once: true });
    });
    // An open that nobody awaited must not become an unhandled rejection.
    this.opened.catch(() => undefined);
    this.socket.addEventListener('message', (event) => {
      this.receive(typeof event.data === 'string' ? event.data : '');
    });
    this.socket.addEventListener('close', (event) => {
      const reason = `closed (${String(event.code)}${event.reason === '' ? '' : ` ${event.reason}`})`;
      for (const handlers of this.streams.values()) handlers.error?.({ code: 'socket-closed', message: reason });
      this.streams.clear();
      for (const listener of this.closeListeners) listener(reason);
      this.closeListeners = [];
    });
  }

  ready(): Promise<void> {
    return this.opened;
  }

  onClose(listener: (reason: string) => void): void {
    this.closeListeners.push(listener);
  }

  /** Opens one stream; the returned id cancels it. */
  async open(endpoint: string, args: Record<string, unknown>, handlers: DshStreamHandlers): Promise<string> {
    await this.opened;
    const streamId = randomUUID();
    this.streams.set(streamId, handlers);
    this.socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }));
    return streamId;
  }

  cancel(streamId: string): void {
    if (!this.streams.delete(streamId)) return;
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: 'cancel', streamId }));
  }

  close(): void {
    this.socket.close();
  }

  private receive(text: string): void {
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (!isRecord(frame)) return;
    const streamId = textOf(frame['streamId']);
    if (streamId === undefined) return;
    const handlers = this.streams.get(streamId);
    if (handlers === undefined) return;
    if (frame['type'] === 'item') {
      handlers.item(frame['value']);
    } else if (frame['type'] === 'end') {
      this.streams.delete(streamId);
      handlers.end?.();
    } else if (frame['type'] === 'error') {
      this.streams.delete(streamId);
      const error = recordOf(frame['error']);
      handlers.error?.({ code: textOf(error['code']) ?? 'stream-error', message: textOf(error['message']) ?? 'stream failed' });
    }
  }
}
