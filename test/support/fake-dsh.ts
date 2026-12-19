// A scripted stand-in for dsh's wire: enough of the RPC and stream surface for a
// session to open, follow a turn, and be asked things. It speaks the same
// frames dsh does (see src/modules/studio/infra/engine/wire.ts), so a session
// cannot tell it from the real one, and tests choose exactly what dsh "does".
import { listOf, recordOf, textOf } from '../../src/modules/studio/infra/engine/json.ts';
import type { DshSocketApi, DshStreamHandlers, DshWireApi } from '../../src/modules/studio/infra/engine/wire.ts';

export interface RecordedCall {
  readonly endpoint: string;
  readonly args: Record<string, unknown>;
}

export class FakeDshSocket implements DshSocketApi {
  readonly streams = new Map<string, { endpoint: string; handlers: DshStreamHandlers }>();
  private closeListeners: ((reason: string) => void)[] = [];
  closed = false;
  private counter = 0;

  private readonly dsh: FakeDsh;

  constructor(dsh: FakeDsh) {
    this.dsh = dsh;
  }

  ready(): Promise<void> {
    return Promise.resolve();
  }
  onClose(listener: (reason: string) => void): void {
    this.closeListeners.push(listener);
  }
  open(endpoint: string, _args: Record<string, unknown>, handlers: DshStreamHandlers): Promise<string> {
    this.counter += 1;
    const id = `stream-${String(this.counter)}`;
    this.streams.set(id, { endpoint, handlers });
    // dsh answers a fresh stream on its own: `ready` for $events, a snapshot for a follow.
    queueMicrotask(() => {
      if (endpoint === '$events') handlers.item({ type: 'ready', clientId: 'client-1' });
      if (endpoint === 'session/follow') handlers.item({ type: 'snapshot', cursor: 0, records: [] });
    });
    this.dsh.opened.push(endpoint);
    return Promise.resolve(id);
  }
  cancel(streamId: string): void {
    this.streams.delete(streamId);
  }
  close(): void {
    this.closed = true;
    for (const listener of this.closeListeners) listener('closed');
    this.closeListeners = [];
  }
  /** Emits to every open stream of one endpoint. */
  emit(endpoint: string, value: unknown): void {
    for (const stream of this.streams.values()) if (stream.endpoint === endpoint) stream.handlers.item(value);
  }
  end(endpoint: string): void {
    for (const stream of this.streams.values()) if (stream.endpoint === endpoint) stream.handlers.end?.();
  }
}

export class FakeDsh implements DshWireApi {
  readonly calls: RecordedCall[] = [];
  readonly opened: string[] = [];
  readonly sock = new FakeDshSocket(this);
  /** Runs when a prompt arrives; the test emits the turn's events from here. */
  onPrompt: (requestId: string, text: string) => void = () => undefined;
  private seq = 0;

  call(endpoint: string, args: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ endpoint, args });
    if (endpoint === 'session/create') return Promise.resolve({ sessionId: 'sess-1' });
    if (endpoint === 'session/prompt') {
      const request = recordOf(args['request']);
      const text = textOf(recordOf(listOf(request['content'])[0])['text']) ?? '';
      setTimeout(() => { this.onPrompt(textOf(request['requestId']) ?? '', text); }, 0);
    }
    return Promise.resolve({});
  }
  socket(): FakeDshSocket {
    return this.sock;
  }

  /** One durable event on the session's follow stream. */
  event(type: string, data: Record<string, unknown>): void {
    this.seq += 1;
    this.sock.emit('session/follow', { type: 'event', event: { type, seq: this.seq, data } });
  }
  /** The frames a turn started by `requestId` produces up to its first message. */
  startTurn(requestId: string, turn = 1): void {
    this.event('turn/start', { turn });
    this.event('user/message', { turn, source: { rpcId: requestId } });
  }
  endTurn(turn: number, reason: Record<string, unknown> = { kind: 'completed' }): void {
    this.event('turn/end', { turn, reason });
  }
  /** dsh asks a waterfall request of this client (an approval or a question). */
  waterfall(event: string, request: unknown, agentId = 'sess-1', eventId = `evt-${String(this.calls.length)}`): void {
    this.sock.emit('$events', { type: 'waterfall', event, eventId, agentId, request });
  }
  called(endpoint: string): RecordedCall[] {
    return this.calls.filter((call) => call.endpoint === endpoint);
  }
}
