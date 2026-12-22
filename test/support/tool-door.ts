// A tool door for tests: an HTTP server speaking the wire types of
// src/modules/studio/domain/tools.ts, with a scripted answer per request and a
// record of what each request carried (path, token, body). The server side of
// the real door is built later; this is the other end of the workshop's client.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { portOf } from './net.ts';
import type {
  CheckThemeResponse,
  GenerateImagesResponse,
  LookAtPagesResponse,
  ProductImagesResponse,
  ReadStoreResponse,
  ToolErrorResponse,
} from '../../src/modules/studio/domain/tools.ts';

export interface DoorSeen {
  readonly tool: string;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

export type DoorReply = {
  readonly status: number;
  readonly json: CheckThemeResponse | GenerateImagesResponse | LookAtPagesResponse | ProductImagesResponse | ReadStoreResponse | ToolErrorResponse;
};

export type DoorHandler = (tool: string, body: unknown) => DoorReply;

export class ToolDoor {
  readonly seen: DoorSeen[] = [];
  handler: DoorHandler = () => ({ status: 500, json: { error: { code: 'unscripted', message: 'no handler' } } });
  private readonly server: Server;
  private port = 0;

  constructor() {
    this.server = createServer((request: IncomingMessage, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const tool = (request.url ?? '').replace(/^\/tools\//, '');
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        this.seen.push({ tool, authorization: request.headers.authorization, body });
        const reply = this.handler(tool, body);
        response.writeHead(reply.status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(reply.json));
      });
    });
  }

  /** Listens on every interface so a workshop on the workshop network can reach it. */
  async start(host = '127.0.0.1'): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, host, resolve));
    this.port = portOf(this.server);
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => { this.server.close(() => { resolve(); }); });
  }

  /** The door's base url as a client at `address` (e.g. `http://127.0.0.1`) reaches it. */
  urlFrom(address: string): string {
    return `${address}:${String(this.port)}/tools`;
  }
}
