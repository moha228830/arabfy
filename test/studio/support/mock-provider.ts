// A local stand-in for the model provider: an in-process HTTP server that speaks
// OpenAI-compatible chat completions (OpenRouter flavour: the cost rides in
// `usage.cost`), streaming and not, with a script of answers per request. It
// records every request it receives, so a test can prove it saw nothing.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly raw: string;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface OkStep {
  readonly status: 200;
  /** USD as the provider reports it (a JSON number); omitted: no cost in usage. */
  readonly cost?: number;
  readonly text?: string;
  readonly id?: string;
  /** Hold the answer until release() or until the client goes away. */
  readonly hold?: boolean;
  /** A stream sends its first chunk and then goes quiet until the client leaves. */
  readonly stall?: boolean;
}

export interface FailStep {
  readonly status: number;
  readonly retryAfter?: string;
  /** The error body; tests put the provider key in it to prove the relay never echoes it. */
  readonly body?: string;
}

export type Step = OkStep | FailStep;

const DEFAULT_STEP: OkStep = { status: 200, cost: 0.001 };

function isOk(step: Step): step is OkStep {
  return step.status === 200;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString('utf8');
}

function parseObject(raw: string): Readonly<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
  } catch {
    return {};
  }
}

export class MockProvider {
  readonly requests: RecordedRequest[] = [];
  /** Requests whose connection closed before the answer was finished. */
  closedEarly = 0;
  /** Called when a request arrives, before it is answered. */
  onRequest: ((request: RecordedRequest) => Promise<void> | void) | undefined;
  private script: Step[] = [];
  private held: (() => void)[] = [];
  private server: Server | undefined;

  get baseUrl(): string {
    const address = this.server?.address();
    if (address === null || address === undefined || typeof address === 'string') throw new Error('mock provider is not listening');
    return `http://127.0.0.1:${String(address.port)}`;
  }

  /** The next requests are answered by these steps in order; the last one repeats. */
  setScript(...steps: Step[]): void {
    this.script = steps;
    this.requests.length = 0;
  }

  release(): void {
    for (const go of this.held.splice(0)) go();
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
  }

  async stop(): Promise<void> {
    this.release();
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const raw = await readBody(req);
    const recorded: RecordedRequest = {
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
      raw,
      body: parseObject(raw),
    };
    this.requests.push(recorded);
    const index = this.requests.length - 1;
    const step = this.script[Math.min(index, this.script.length - 1)] ?? DEFAULT_STEP;
    res.on('close', () => {
      if (!res.writableFinished) this.closedEarly += 1;
    });
    await this.onRequest?.(recorded);
    if (!isOk(step)) {
      if (step.retryAfter !== undefined) res.setHeader('retry-after', step.retryAfter);
      res.writeHead(step.status, { 'content-type': 'application/json' });
      res.end(step.body ?? JSON.stringify({ error: { message: 'busy', code: step.status } }));
      return;
    }
    if (step.hold === true) {
      await new Promise<void>((resolve) => {
        this.held.push(resolve);
        res.on('close', resolve);
      });
      if (res.destroyed) return;
    }
    if (recorded.body['stream'] === true) this.stream(res, step);
    else this.json(res, step);
  }

  private usage(step: OkStep): Record<string, unknown> {
    return { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19, ...(step.cost === undefined ? {} : { cost: step.cost }) };
  }

  private json(res: ServerResponse, step: OkStep): void {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: step.id ?? 'gen-mock-1',
        model: 'provider-model',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: step.text ?? 'مرحبا' } }],
        usage: this.usage(step),
      }),
    );
  }

  private stream(res: ServerResponse, step: OkStep): void {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const id = step.id ?? 'gen-mock-1';
    const chunk = (delta: Record<string, unknown>): string =>
      `data: ${JSON.stringify({ id, model: 'provider-model', choices: [{ index: 0, delta }] })}\n\n`;
    res.write(chunk({ role: 'assistant', content: step.text ?? 'مر' }));
    if (step.stall === true) return;
    res.write(chunk({ content: 'حبا' }));
    res.write(`data: ${JSON.stringify({ id, model: 'provider-model', choices: [], usage: this.usage(step) })}\n\n`);
    res.end('data: [DONE]\n\n');
  }
}
