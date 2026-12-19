// One dsh session per run, driven the way dsh's own browser client drives it.
//
// Moved from nobel src/engines/dsh/session.ts at 540d4b99 and cut to what a
// one-shot run needs. A turn is: follow the session's log from a snapshot
// cursor, submit the words verbatim as a queued prompt, and read durable events
// until the `turn/end` of the turn that prompt started. Nothing is added to the
// words and nothing is injected afterwards: the harness's own loop decides
// everything between the prompt and the end.
//
// Two things dsh asks of whoever is at its browser, both handled here:
//   - Approvals are answered `allowed-once`: a person who always presses allow.
//     The workshop's wall is the boundary, and an unanswered approval would
//     block the turn forever.
//   - A question (`ask_user_question`) ends the run. dsh keeps its turn open
//     while it waits, so the run is not left to wait: the engine returns the
//     question and the answer starts a new run with it in the context pack
//     (spec 12.2 rule 9). The question is deliberately never answered here.
//
// Dropped as nobel's product: the platform queue of the merchant's words,
// resuming a lost follow, re-showing a question after a restart, and the
// question card's answer text. Each existed because a project's session
// outlived many turns; here a workshop and its dsh live for one run.
//
// dsh sends every request to every connected `$events` client, stamped with the
// asking agent's id, which is its session's id. Another session's request is
// released unanswered (`next`) so its own client can answer it.
import { randomUUID } from 'node:crypto';
import { logText, numberOf, recordOf, textOf } from './json.ts';
import {
  questionsOf,
  usageOf,
  visibleText,
  type DshQuestionItem,
  type DshUsage,
} from './session-reading.ts';
import { DSH_EVENTS_ENDPOINT, DSH_EVENTS_RESULT_ENDPOINT, DshRpcError, type DshSocketApi, type DshWireApi } from './wire.ts';

export type { DshQuestionItem, DshUsage } from './session-reading.ts';

export interface DshTurnHooks {
  /** The visible text of one finished assistant message. */
  readonly say: (text: string) => void;
  /** One tool call: the tool's own name and its arguments as dsh sent them (JSON text). */
  readonly call: (name: string, args: string) => void;
  /** A call's result, once per call, with the tool's name and whether it failed. */
  readonly result?: (tool: string, isError: boolean) => void;
  readonly usage?: (usage: DshUsage) => void;
}

/** dsh's closed set of turn endings, plus ours: `question`, `capped` (the ceiling) and `lost` (a stream that died first). */
export type DshTurnEnd =
  | 'question'
  | 'capped'
  | 'completed'
  | 'aborted'
  | 'blocked'
  | 'error'
  | 'max-tokens'
  | 'interrupted'
  | 'forked'
  | 'lost';

export interface DshTurnResult {
  readonly end: DshTurnEnd;
  readonly detail?: string;
  /** On `question` only. */
  readonly questions?: readonly DshQuestionItem[];
}

export interface DshSessionOptions {
  /** How long a stop waits for dsh to confirm before the turn is declared aborted anyway. */
  readonly cancelGraceMs?: number;
  /** The platform's log, for every request not answered as this session's own. */
  readonly log?: (line: string) => void;
}

const DEFAULT_CANCEL_GRACE_MS = 5_000;
const OPEN_TIMEOUT_MS = 60_000;

const TURN_ENDS: readonly DshTurnEnd[] = ['completed', 'aborted', 'blocked', 'error', 'max-tokens', 'interrupted', 'forked'];

function turnEnd(kind: unknown): DshTurnEnd {
  return TURN_ENDS.find((one) => one === kind) ?? 'completed';
}

export class DshSession {
  private readonly wire: DshWireApi;
  private readonly socket: DshSocketApi;
  private readonly options: DshSessionOptions;
  private clientId: string | undefined;
  private id = '';
  private ended = false;
  /** Set while a turn is followed: a question lands here and ends it. */
  private onQuestion: ((questions: readonly DshQuestionItem[]) => void) | undefined;

  private constructor(wire: DshWireApi, socket: DshSocketApi, options: DshSessionOptions) {
    this.wire = wire;
    this.socket = socket;
    this.options = options;
    socket.onClose(() => {
      this.ended = true;
    });
  }

  get sessionId(): string {
    return this.id;
  }

  /**
   * Opens the event stream first (approvals and questions must have an
   * answerer before any turn can raise one), then creates the session. Every
   * wait is bounded and a dead socket fails it.
   */
  static async open(wire: DshWireApi, cwd: string, options: DshSessionOptions = {}): Promise<DshSession> {
    const socket = wire.socket();
    const session = new DshSession(wire, socket, options);
    try {
      await socket.ready();
      await within(session.listen(), OPEN_TIMEOUT_MS, 'the event stream did not become ready');
      const created = recordOf(await wire.call('session/create', { request: { cwd } }));
      const sessionId = textOf(created['sessionId']);
      if (sessionId === undefined) throw new DshRpcError('session/create', 'no-session', 'returned no session id');
      session.id = sessionId;
      if (session.ended) throw new Error('dsh socket closed while the session was opening');
      return session;
    } catch (error) {
      socket.close();
      throw error;
    }
  }

  /** Best-effort stop of this session's turn, by plain RPC: it reaches dsh whatever the socket's state. */
  cancelTurn(): void {
    void this.wire.call('session/cancel', { request: { sessionId: this.id } }).catch((error: unknown) => {
      this.options.log?.(`dsh: could not send the stop for session ${this.id}: ${logText(error instanceof Error ? error.message : String(error))}`);
    });
  }

  close(): void {
    this.socket.close();
  }

  /**
   * One turn. It is the turn that carries this call's own request id (dsh
   * stamps it on the user message it appends), so a turn dsh starts by itself
   * is never mistaken for it.
   */
  async run(text: string, hooks: DshTurnHooks, signal: AbortSignal, maxWallClockMs?: number): Promise<DshTurnResult> {
    if (this.ended) return { end: 'lost', detail: 'the session socket is closed' };
    if (signal.aborted) return { end: 'aborted', detail: 'stopped before the prompt was sent' };

    let settled: DshTurnResult | undefined;
    const turnDone = Promise.withResolvers<DshTurnResult>();
    const done = turnDone.promise;
    const finish = (result: DshTurnResult): void => {
      if (settled !== undefined) return;
      settled = result;
      turnDone.resolve(result);
    };

    const requestId = randomUUID();
    const calls = new Map<string, string>();
    let cursor: number | undefined;
    let started: number | undefined;
    let turn: number | undefined;
    const snapshotSeen = Promise.withResolvers<void>();
    const opened = snapshotSeen.promise;

    const onEvent = (type: unknown, data: Record<string, unknown>): void => {
      const at = numberOf(data['turn']);
      if (type === 'turn/start') started = at;
      if (type === 'user/message' && turn === undefined && recordOf(data['source'])['rpcId'] === requestId) turn = started;
      if (turn === undefined || at !== turn) return;
      switch (type) {
        case 'assistant/message': {
          const said = visibleText(data['message']);
          if (said !== '') hooks.say(said);
          const usage = usageOf(data['usage']);
          if (usage !== undefined) hooks.usage?.(usage);
          return;
        }
        case 'tool/call': {
          const name = textOf(data['name']) ?? 'tool';
          const args = typeof data['arguments'] === 'string' ? data['arguments'] : JSON.stringify(data['arguments'] ?? {});
          const callId = textOf(data['callId']);
          if (callId !== undefined) calls.set(callId, name);
          hooks.call(name, args);
          return;
        }
        case 'tool/result': {
          const message = recordOf(data['message']);
          const tool = calls.get(textOf(message['toolCallId']) ?? '');
          if (tool === undefined) return;
          // Heard once: a later result for the same call finds it gone.
          calls.delete(textOf(message['toolCallId']) ?? '');
          hooks.result?.(tool, message['isError'] === true || data['error'] !== undefined);
          return;
        }
        case 'turn/end': {
          const reason = recordOf(data['reason']);
          const detail = textOf(recordOf(reason['error'])['message']);
          finish({ end: turnEnd(reason['kind']), ...(detail === undefined ? {} : { detail }) });
          return;
        }
        default:
          return;
      }
    };

    this.onQuestion = (questions) => {
      // dsh holds its turn open on the question; the run is over, so the turn is stopped, not left waiting.
      this.cancelTurn();
      finish({ end: 'question', questions });
    };
    const address = { kind: 'session', sessionId: this.id };
    let streamId: string;
    try {
      streamId = await this.socket.open('session/follow', { request: { address } }, {
        item: (value) => {
          const frame = recordOf(value);
          if (frame['type'] === 'snapshot') {
            cursor = numberOf(frame['cursor']) ?? -1;
            snapshotSeen.resolve();
            return;
          }
          if (frame['type'] !== 'event' || cursor === undefined) return;
          const event = recordOf(frame['event']);
          const seq = numberOf(event['seq']);
          if (seq !== undefined && seq <= cursor) return;
          onEvent(event['type'], recordOf(event['data']));
        },
        end: () => { finish({ end: 'lost', detail: 'the session stream ended before the turn did' }); },
        error: (failure) => { finish({ end: 'lost', detail: `${failure.code}: ${failure.message}` }); },
      });
    } catch (error) {
      this.onQuestion = undefined;
      return { end: 'lost', detail: error instanceof Error ? error.message : String(error) };
    }

    const grace = this.options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
    let capped = false;
    const cancel = (): void => {
      this.cancelTurn();
      setTimeout(() => { finish({ end: 'aborted', detail: 'stopped' }); }, grace).unref();
    };
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const cap =
      maxWallClockMs === undefined
        ? undefined
        : setTimeout(() => {
            capped = true;
            cancel();
          }, maxWallClockMs);

    try {
      const early = await Promise.race([opened.then(() => undefined), done]);
      if (early !== undefined) return early;
      if (signal.aborted) return { end: 'aborted', detail: 'stopped before the prompt was sent' };
      await this.wire.call('session/prompt', {
        request: { requestId, sessionId: this.id, mode: 'queue', content: [{ type: 'text', text }] },
      });
      const result = await done;
      return capped && result.end === 'aborted' ? { end: 'capped' } : result;
    } catch (error) {
      return { end: 'lost', detail: error instanceof Error ? error.message : String(error) };
    } finally {
      if (cap !== undefined) clearTimeout(cap);
      signal.removeEventListener('abort', cancel);
      this.socket.cancel(streamId);
      this.onQuestion = undefined;
    }
  }

  /**
   * The `$events` stream: approvals and questions arrive here. Settles on its
   * `ready` frame and fails on anything that ends it first.
   */
  private listen(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let ready = false;
      // The stream ending after `ready` closes the socket: a session nobody answers for is done.
      const gone = (why: string): void => {
        if (!ready) reject(new Error(`dsh event stream ${why}`));
        else if (!this.ended) this.socket.close();
      };
      this.socket.onClose((reason) => {
        if (!ready) reject(new Error(`dsh event stream ${reason}`));
      });
      this.socket
        .open(DSH_EVENTS_ENDPOINT, {}, {
          item: (value) => {
            const frame = recordOf(value);
            const clientId = textOf(frame['clientId']);
            if (frame['type'] === 'ready' && clientId !== undefined) {
              this.clientId = clientId;
              ready = true;
              resolve();
              return;
            }
            const eventId = textOf(frame['eventId']);
            if (frame['type'] !== 'waterfall' || eventId === undefined) return;
            this.waterfall(String(frame['event']), eventId, frame['agentId'], frame['request']);
          },
          end: () => { gone('ended'); },
          error: (failure) => { gone(`failed: ${failure.code}`); },
        })
        .catch(reject);
    });
  }

  /** One approval or question from dsh, answered only when it is this session's own. */
  private waterfall(event: string, eventId: string, agentId: unknown, request: unknown): void {
    const clientId = this.clientId;
    if (clientId === undefined) return;
    const reply = (outcome: unknown): void => {
      void this.wire.call(DSH_EVENTS_RESULT_ENDPOINT, { clientId, eventId, outcome }).catch(() => undefined);
    };
    if (typeof agentId === 'string' && agentId !== this.id) {
      this.options.log?.(`dsh: ${logText(event)} for another session (${logText(agentId)}), ours is ${this.id}`);
      reply({ kind: 'next' });
      return;
    }
    if (event === 'approval/request') {
      reply({ kind: 'result', value: 'allowed-once' });
      return;
    }
    if (event === 'user-questions/request') {
      const questions = questionsOf(request);
      if (questions.length === 0 || this.onQuestion === undefined) {
        // Ours but unreadable, or nobody follows a turn: released, and said so, never silent.
        this.options.log?.(`dsh: a question for session ${this.id} could not be read or has no turn to end`);
        reply({ kind: 'next' });
        return;
      }
      this.onQuestion(questions);
      return;
    }
    this.options.log?.(`dsh: ${logText(event)} is a request this client does not answer`);
    reply({ kind: 'next' });
  }
}

function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new Error(`dsh: ${what} within ${String(ms)}ms`)); }, ms);
    }),
  ]).finally(() => { clearTimeout(timer); });
}

