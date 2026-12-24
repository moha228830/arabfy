// SCL-9 (spec 18.1): after SIGTERM /readyz answers 503 at once, the requests in flight finish, and the process exits
// within 30 seconds even when something hangs.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { createShutdown } from '../../src/compose/shutdown.ts';
import { startApplication, type Application } from '../../src/main.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const SAVED_DATABASE = process.env['PGDATABASE'];
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let td: TestDatabase;
beforeAll(async () => {
  td = await createTestDatabase();
  process.env['PGDATABASE'] = td.name;
});
afterAll(async () => {
  if (SAVED_DATABASE === undefined) delete process.env['PGDATABASE'];
  else process.env['PGDATABASE'] = SAVED_DATABASE;
  await td.drop();
});

const SLOW_MS = 1200;
let running: Application | undefined;
afterEach(async () => {
  await running?.stop();
  running = undefined;
});

async function boot(): Promise<{ app: Application; base: string }> {
  const app = await startApplication(loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0' }), {
    extraPlugins: () => [
      (routes) => {
        routes.get('/slow', { kind: 'public' }, async () => {
          await sleep(SLOW_MS);
          return { done: true };
        });
      },
    ],
  });
  running = app;
  return { app, base: `http://127.0.0.1:${String(app.listeners.addresses().find((b) => b.name === 'app')?.port)}` };
}

function exits(): { exit: (code: number) => void; code: () => Promise<number> } {
  const codes = Promise.withResolvers<number>();
  return { exit: (code) => codes.resolve(code), code: () => codes.promise };
}

describe('after SIGTERM, in the running program', () => {
  it('says not ready at once, finishes the request in flight, then exits cleanly', async () => {
    const { app, base } = await boot();
    expect((await fetch(`${base}/readyz`)).status).toBe(200);
    const inFlight = fetch(`${base}/slow`);
    await sleep(200);

    const gone = exits();
    const stopped = Date.now();
    createShutdown({ app, drainMs: 500, forceExitMs: 20_000, exit: gone.exit, log: () => undefined })('SIGTERM');
    const ready = await fetch(`${base}/readyz`);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({ status: 'not_ready', checks: { draining: 'yes' } });
    expect(Date.now() - stopped).toBeLessThan(400);

    const answered = await inFlight;
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual({ done: true });
    expect(await gone.code()).toBe(0);
    running = undefined;
  });

  it('stops taking new connections once the drain delay is over', async () => {
    const { app, base } = await boot();
    const gone = exits();
    createShutdown({ app, drainMs: 100, forceExitMs: 20_000, exit: gone.exit, log: () => undefined })('SIGTERM');
    expect(await gone.code()).toBe(0);
    await expect(fetch(`${base}/healthz`)).rejects.toThrow();
    running = undefined;
  });
});

describe('when something hangs', () => {
  it('leaves by force at the deadline, with a failure code, though the stop never ends', async () => {
    const gone = exits();
    const started = Date.now();
    createShutdown({ app: { beginDrain: () => undefined, stop: () => new Promise<never>(() => undefined) }, drainMs: 0, forceExitMs: 400, exit: gone.exit, log: () => undefined })('SIGTERM');
    expect(await gone.code()).toBe(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
  });

  it('does not leave by force when the stop ends in time, and answers a second signal with nothing', async () => {
    const gone = exits();
    const calls: number[] = [];
    const shutdown = createShutdown({ app: { beginDrain: () => undefined, stop: () => Promise.resolve() }, drainMs: 0, forceExitMs: 300, exit: (code) => { calls.push(code); gone.exit(code); }, log: () => undefined });
    shutdown('SIGTERM');
    shutdown('SIGINT');
    expect(await gone.code()).toBe(0);
    await sleep(500);
    expect(calls).toEqual([0]);
  });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (address === null || typeof address === 'string' ? reject(new Error('no port')) : resolve(address.port)));
    });
  });
}

describe('the program as a process', () => {
  it('turns not ready on SIGTERM and exits 0 within the deadline', async () => {
    const [appPort, storefrontPort] = [await freePort(), await freePort()];
    const child = spawn(process.execPath, ['src/main.ts'], {
      env: { ...process.env, PGDATABASE: td.name, APP_PORT: String(appPort), STOREFRONT_PORT: String(storefrontPort), ARABFY_DRAIN_MS: '2500', ARABFY_FORCE_EXIT_MS: '20000' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const closed = new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)));
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const base = `http://127.0.0.1:${String(appPort)}`;
    for (let tries = 0; tries < 400 && !output.includes('"name":"storefront"'); tries += 1) await sleep(100);
    try {
      expect((await fetch(`${base}/readyz`)).status).toBe(200);
    } catch (error) {
      child.kill('SIGKILL');
      throw error;
    }

    const signalled = Date.now();
    child.kill('SIGTERM');
    await sleep(300);
    expect((await fetch(`${base}/readyz`)).status).toBe(503);
    expect(await closed).toBe(0);
    expect(Date.now() - signalled).toBeLessThan(30_000);
  }, 90_000);
});
