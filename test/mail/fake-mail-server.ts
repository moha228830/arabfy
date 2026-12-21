// A local stand-in for the mail provider's HTTP API: it records what it was sent and answers as told.
import { createServer, type IncomingMessage, type Server } from 'node:http';

export interface Received {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingMessage['headers'];
  readonly body: string;
}

export interface FakeMail {
  readonly url: string;
  readonly received: Received[];
  /** One status per call, then the last one repeats; `'hang'` never answers; `'redirect'` answers 302. */
  answer(...steps: readonly (number | 'hang' | 'redirect')[]): void;
  close(): Promise<void>;
}

export async function startFakeMail(): Promise<FakeMail> {
  const received: Received[] = [];
  let steps: readonly (number | 'hang' | 'redirect')[] = [200];
  let calls = 0;
  const hanging = new Set<IncomingMessage['socket']>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      const step = steps[Math.min(calls, steps.length - 1)] ?? 200;
      calls += 1;
      if (step === 'hang') {
        hanging.add(req.socket);
        return;
      }
      if (step === 'redirect') {
        res.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' }).end();
        return;
      }
      res.writeHead(step, { 'content-type': 'application/json' }).end(JSON.stringify({ echoed: 'secret-echo@example.com' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${String(port)}/send`,
    received,
    answer(...next) {
      steps = next;
      calls = 0;
    },
    close() {
      for (const socket of hanging) socket.destroy();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
