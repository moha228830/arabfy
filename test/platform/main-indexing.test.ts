// INDEXING=off reaches both listeners of the real program: the platform's and the stores'.
import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { startApplication, type Application } from '../../src/main.ts';

let running: Application | undefined;
afterEach(async () => {
  await running?.stop();
  running = undefined;
});

function get(port: number | undefined, host: string, path: string): Promise<{ status: number; robots: string | string[] | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const call = request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, robots: res.headers['x-robots-tag'], body: Buffer.concat(chunks).toString() }));
    });
    call.on('error', reject);
    call.end();
  });
}

async function listenersOf(env: Record<string, string>): Promise<{ app: number | undefined; stores: number | undefined }> {
  running = await startApplication(loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0', ...env }));
  const bound = running.listeners.addresses();
  return { app: bound.find((b) => b.name === 'app')?.port, stores: bound.find((b) => b.name === 'storefront')?.port };
}

describe('INDEXING in the running program', () => {
  it('off: every page of the platform and of the stores says noindex, and robots.txt disallows all', async () => {
    const { app, stores } = await listenersOf({ INDEXING: 'off' });
    for (const [port, host, path] of [
      [app, 'arabfy.localhost', '/'],
      [app, 'arabfy.localhost', '/nothing-here'],
      [app, 'admin.arabfy.localhost', '/'],
      [stores, 'nobody.stores.localhost', '/'],
      [stores, 'checkout.stores.localhost', '/'],
      [stores, 'media.stores.localhost', '/x'],
    ] as const) {
      expect((await get(port, host, path)).robots, `${host}${path}`).toBe('noindex, nofollow');
    }
    for (const [port, host] of [[stores, 'nobody.stores.localhost'], [app, 'arabfy.localhost']] as const) {
      const robots = await get(port, host, '/robots.txt');
      expect(robots.status).toBe(200);
      expect(robots.body).toBe('User-agent: *\nDisallow: /\n');
    }
  }, 60_000);

  it('on (the default): no such header on either', async () => {
    const { app, stores } = await listenersOf({});
    expect((await get(app, 'arabfy.localhost', '/nothing-here')).robots).toBeUndefined();
    expect((await get(stores, 'nobody.stores.localhost', '/robots.txt')).body).not.toBe('User-agent: *\nDisallow: /\n');
  }, 60_000);
});
