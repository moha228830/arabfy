// A local OpenAI-compatible model server standing in for the relay, so the real
// engine can be driven end to end without a real model. It speaks what dsh's
// `openai-completions` route speaks: `POST /chat/completions` answered as a
// server-sent stream, and `GET /models`. A test scripts each model turn: say
// something, call tools, fail, or hang until the client lets go.
//
// It records every request (path, headers, body), which is how the contract
// suite proves the routing: the url, the job token, and the model id dsh sent.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { portOf } from './net.ts';
import { isRecord } from '../../src/modules/studio/infra/engine/json.ts';

export interface ModelRequest {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | undefined;
  readonly body: Record<string, unknown>;
}

export interface ToolCallSpec {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export type ModelReply =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'tools'; readonly calls: readonly ToolCallSpec[]; readonly text?: string }
  | { readonly kind: 'error'; readonly status: number; readonly message: string }
  /** Never answers: the request stays open until the client closes it. */
  | { readonly kind: 'hang' };

export type ModelScript = (request: ModelRequest, index: number) => ModelReply;

function chunk(model: string, delta: Record<string, unknown>, finish: string | null): string {
  const frame = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] };
  return `data: ${JSON.stringify(frame)}\n\n`;
}

function stream(model: string, reply: ModelReply & { kind: 'text' | 'tools' }): string {
  const parts: string[] = [chunk(model, { role: 'assistant', content: '' }, null)];
  const text = reply.kind === 'text' ? reply.text : reply.text;
  if (text !== undefined && text !== '') parts.push(chunk(model, { content: text }, null));
  if (reply.kind === 'tools') {
    reply.calls.forEach((call, index) => {
      parts.push(chunk(model, { tool_calls: [{ index, id: `call_${String(index)}_${call.name}`, type: 'function', function: { name: call.name, arguments: '' } }] }, null));
      parts.push(chunk(model, { tool_calls: [{ index, function: { arguments: JSON.stringify(call.arguments) } }] }, null));
    });
  }
  parts.push(chunk(model, {}, reply.kind === 'tools' ? 'tool_calls' : 'stop'));
  const usage = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1, model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } };
  parts.push(`data: ${JSON.stringify(usage)}\n\n`, 'data: [DONE]\n\n');
  return parts.join('');
}

export class MockModel {
  readonly requests: ModelRequest[] = [];
  script: ModelScript = () => ({ kind: 'text', text: 'ok' });
  private readonly server: Server;
  private readonly open = new Set<ServerResponse>();
  private port = 0;

  constructor() {
    this.server = createServer((request, response) => { this.handle(request, response); });
  }

  /** Listens on every interface, so a workshop on the workshop network reaches it. */
  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '0.0.0.0', resolve));
    this.port = portOf(this.server);
  }

  async stop(): Promise<void> {
    for (const response of this.open) response.destroy();
    await new Promise<void>((resolve) => { this.server.close(() => { resolve(); }); });
  }

  /** The url a workshop uses, given this program's address on the workshop network. */
  urlFrom(address: string): string {
    return `${address}:${String(this.port)}`;
  }

  /** The first non-loopback IPv4 address; tests that know the workshop network pass their own instead. */
  static localAddress(): string {
    for (const list of Object.values(networkInterfaces())) {
      for (const info of list ?? []) if (info.family === 'IPv4' && !info.internal) return `http://${info.address}`;
    }
    return 'http://127.0.0.1';
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    const chunks: Buffer[] = [];
    request.on('data', (piece: Buffer) => chunks.push(piece));
    request.on('end', () => {
      const path = (request.url ?? '').split('?')[0] ?? '';
      let body: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (isRecord(parsed)) body = { ...parsed };
      } catch {
        // an unreadable body is recorded as empty
      }
      const recorded: ModelRequest = { method: request.method ?? '', path, authorization: request.headers.authorization, body };
      this.requests.push(recorded);
      if (request.method === 'GET' && path.endsWith('/models')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ object: 'list', data: [{ id: 'test/model-1', object: 'model' }] }));
        return;
      }
      if (request.method !== 'POST' || !path.endsWith('/chat/completions')) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: `no route for ${path}` } }));
        return;
      }
      const index = this.requests.filter((one) => one.path.endsWith('/chat/completions')).length - 1;
      const reply = this.script(recorded, index);
      const model = typeof body['model'] === 'string' ? body['model'] : 'unknown';
      if (reply.kind === 'error') {
        response.writeHead(reply.status, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: reply.message, type: 'mock_error', code: reply.status } }));
        return;
      }
      this.open.add(response);
      response.on('close', () => { this.open.delete(response); });
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      if (reply.kind === 'hang') {
        response.write(': waiting\n\n');
        return;
      }
      response.end(stream(model, reply));
    });
  }

  /** Streams still open: a stop must end them, or the provider keeps spending. */
  openStreams(): number {
    return this.open.size;
  }

  /** Chat requests only (not `GET /models`). */
  chats(): readonly ModelRequest[] {
    return this.requests.filter((one) => one.path.endsWith('/chat/completions'));
  }
}
