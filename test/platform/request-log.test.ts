// OBS-1 (spec 18.1): every request on both listeners writes exactly one line with the request id, the store (when the
// request resolved one), the route as the template that matched, the status, the duration and the instance. A server
// built outside the one shared builder is refused by the gate.
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { createDatabase } from '../../src/kernel/db/index.ts';
import { buildServer } from '../../src/kernel/http/build-server.ts';
import { startApplication, type Application } from '../../src/main.ts';
import { check } from '../../tools/gates/server-builder.gate.ts';
import { makeTree, removeTrees } from '../gates/tree.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const FREE_PORTS = { APP_PORT: '0', STOREFRONT_PORT: '0', ARABFY_INSTANCE: 'web-7' };
const STORE = '7a1f0c52-3d0e-4b57-9a54-6f1d2b8c9e10';

let td: TestDatabase;
const SAVED_DATABASE = process.env['PGDATABASE'];
// The program starts on a copy of the migrated database, as the other tests of the running program do.
beforeAll(async () => {
  td = await createTestDatabase();
  process.env['PGDATABASE'] = td.name;
});
afterAll(async () => {
  if (SAVED_DATABASE === undefined) delete process.env['PGDATABASE'];
  else process.env['PGDATABASE'] = SAVED_DATABASE;
  await td.drop();
});

let running: Application | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await running?.stop();
  running = undefined;
  await removeTrees();
});

interface RequestLine {
  readonly event: string;
  readonly request_id: string;
  readonly store_id?: string;
  readonly route: string;
  readonly method: string;
  readonly status: number;
  readonly duration_ms: number;
  readonly instance: string;
  readonly listener: string;
}

function isRequestLine(value: unknown): value is RequestLine {
  return typeof value === 'object' && value !== null && 'event' in value && value.event === 'request';
}

/** Every JSON line the program writes to stdout while `act` runs, in order. */
async function linesWritten(act: () => Promise<void>): Promise<RequestLine[]> {
  const written: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  });
  await act();
  // The line is written when the connection closes, which can be just after the client has its answer.
  await new Promise((resolve) => setTimeout(resolve, 100));
  return written
    .flatMap((chunk) => chunk.split('\n'))
    .filter((line) => line.startsWith('{'))
    .map((line): unknown => JSON.parse(line))
    .filter(isRequestLine);
}

function portOf(app: Application, name: string): number {
  const port = app.listeners.addresses().find((a) => a.name === name)?.port;
  if (port === undefined) throw new Error(`no listener ${name}`);
  return port;
}

describe('OBS-1: one request line per request, on both listeners', () => {
  it('app listener: the id the caller sent, the route template, the status, the duration and the instance', async () => {
    running = await startApplication(loadConfig(FREE_PORTS));
    const port = portOf(running, 'app');
    const lines = await linesWritten(async () => {
      const res = await fetch(`http://127.0.0.1:${String(port)}/v1/health`, { headers: { 'x-request-id': 'req-abc-123' } });
      expect(res.headers.get('x-request-id')).toBe('req-abc-123');
      await res.text();
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ listener: 'app', request_id: 'req-abc-123', route: '/v1/health', method: 'GET', status: 200, instance: 'web-7' });
    expect(lines[0]?.duration_ms).toBeGreaterThanOrEqual(0);
    expect(lines[0]).not.toHaveProperty('store_id');
  }, 60_000);

  it('app listener: a route with a parameter is logged as its template, never the raw path or the query', async () => {
    running = await startApplication(loadConfig(FREE_PORTS));
    const port = portOf(running, 'app');
    const lines = await linesWritten(async () => {
      await (await fetch(`http://127.0.0.1:${String(port)}/v1/stores/${STORE}/profile?phone=0501234567`)).text();
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.route).toBe('/v1/stores/:storeId/profile');
    expect(JSON.stringify(lines[0])).not.toContain(STORE);
    expect(JSON.stringify(lines[0])).not.toContain('0501234567');
  }, 60_000);

  it('app listener: a path nobody declared is one line too, with a route that is not the path', async () => {
    running = await startApplication(loadConfig(FREE_PORTS));
    const port = portOf(running, 'app');
    const lines = await linesWritten(async () => {
      await (await fetch(`http://127.0.0.1:${String(port)}/v1/no-such-thing/${STORE}`)).text();
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ status: 404, route: 'unmatched' });
  }, 60_000);

  it('storefront listener: a request id is made and returned, and one line is written', async () => {
    running = await startApplication(loadConfig(FREE_PORTS));
    const port = portOf(running, 'storefront');
    let answered = '';
    const lines = await linesWritten(async () => {
      const res = await fetch(`http://127.0.0.1:${String(port)}/products/oud?ref=a@b.example`);
      answered = res.headers.get('x-request-id') ?? '';
      await res.text();
    });
    expect(answered).not.toBe('');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ listener: 'storefront', request_id: answered, instance: 'web-7', method: 'GET' });
    expect(typeof lines[0]?.status).toBe('number');
    expect(JSON.stringify(lines[0])).not.toContain('a@b.example');
  }, 60_000);

  it('names the store once a use case resolved one, and only then', async () => {
    const db = createDatabase();
    const lines: unknown[] = [];
    const app = buildServer({ listener: 'app', telemetry: { begin: () => undefined, end: (record) => void lines.push(record) } });
    app.get('/with-store', async () => {
      await db.withStore(STORE, () => Promise.resolve());
      return { ok: true };
    });
    app.get('/without-store', () => ({ ok: true }));
    await app.inject('/with-store');
    await app.inject('/without-store');
    await Promise.all([app.close(), db.close()]);
    expect(lines).toMatchObject([{ route: '/with-store', storeId: STORE }, { route: '/without-store' }]);
    expect(lines[1]).not.toHaveProperty('storeId');
  });

  it('a request the client drops is still one line, and the in-flight count comes back down', async () => {
    const begun: string[] = [];
    const ended: { status: number }[] = [];
    const app = buildServer({ listener: 'app', telemetry: { begin: (l) => void begun.push(l), end: (r) => void ended.push(r) } });
    app.get('/slow', async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { ok: true };
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const controller = new AbortController();
    const dropped = fetch(`http://127.0.0.1:${String(port)}/slow`, { signal: controller.signal }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    await dropped;
    await new Promise((resolve) => setTimeout(resolve, 400));
    await app.close();
    expect(begun).toHaveLength(1);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.status).toBe(499);
  });
});

describe('OBS-1: the gate that keeps every server on the shared builder', () => {
  const builder = "import Fastify from 'fastify';\nexport const build = () => Fastify({ logger: false });\n";

  it('passes when only the builder constructs a server', async () => {
    const root = await makeTree({
      'src/kernel/http/build-server.ts': builder,
      'src/compose/storefront.ts': "import { buildServer } from '../kernel/http/build-server.ts';\nexport const app = buildServer({ listener: 'storefront' });\n",
    });
    expect(await check(root)).toEqual([]);
  });

  it('refuses a server built directly, with its file and line', async () => {
    const root = await makeTree({
      'src/kernel/http/build-server.ts': builder,
      'src/compose/storefront.ts': "import Fastify from 'fastify';\n\nexport const app = Fastify({ logger: false });\n",
    });
    const problems = await check(root);
    expect(problems).toEqual([expect.stringContaining('src/compose/storefront.ts:3')]);
  });

  it('refuses a renamed import and a bare call with no options', async () => {
    const root = await makeTree({
      'src/kernel/http/build-server.ts': builder,
      'src/compose/a.ts': "import fastify from 'fastify';\nexport const a = fastify();\n",
      'src/compose/b.ts': "import { fastify } from 'fastify';\nexport const b = fastify({});\n",
    });
    expect(await check(root)).toHaveLength(2);
  });

  it('does not mistake a word in a comment or a string for a server', async () => {
    const root = await makeTree({
      'src/kernel/http/build-server.ts': builder,
      'src/compose/c.ts': "// Fastify({ logger }) is built in the builder\nexport const c = 'Fastify(';\n",
    });
    expect(await check(root)).toEqual([]);
  });

  it('holds on the real source tree', async () => {
    expect(await check(fileURLToPath(new URL('../../', import.meta.url)))).toEqual([]);
  });
});

