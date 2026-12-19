// The composition root (spec 5, 12.3): it starts, listens only where the binding
// rule allows, answers through the one server, and stops cleanly on SIGTERM.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { isWildcardAddress } from '../../src/kernel/http/binding.ts';
import { startApplication, type Application } from '../../src/main.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FREE_PORTS = { APP_PORT: '0', STOREFRONT_PORT: '0' };

let running: Application | undefined;
afterEach(async () => {
  await running?.stop();
  running = undefined;
});

describe('startApplication', () => {
  it('listens on loopback, never on a wildcard, and serves the declared routes', async () => {
    running = await startApplication(loadConfig(FREE_PORTS));
    const bound = running.listeners.addresses();
    expect(bound.map((b) => b.name)).toEqual(['app', 'storefront']);
    for (const one of bound) {
      expect(one.address).toBe('127.0.0.1');
      expect(isWildcardAddress(one.address)).toBe(false);
    }
    const port = bound[0]?.port;
    const health = await fetch(`http://127.0.0.1:${String(port)}/v1/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    // A path no module declared answers in the /v1 shape; there is no way around the registry.
    const unknown = await fetch(`http://127.0.0.1:${String(port)}/v1/stores/${crypto.randomUUID()}/products`);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: 'route.not_found' });
  }, 60_000);

  it('does not open the relay or the tool door without the studio keys', async () => {
    running = await startApplication(loadConfig(FREE_PORTS));
    expect(running.listeners.addresses().map((b) => b.name)).not.toContain('relay');
    expect(running.listeners.addresses().map((b) => b.name)).not.toContain('tools');
  }, 60_000);

  it('refuses to start on a wildcard address, before it opens anything', () => {
    expect(() => loadConfig({ ...FREE_PORTS, CORE_ADDRESS: '0.0.0.0' })).toThrow(/wildcard|all addresses/u);
  });
});

describe('the program', () => {
  it('starts, prints where it listens, and exits 0 on SIGTERM', async () => {
    const child = spawn(process.execPath, ['src/main.ts'], { cwd: ROOT, env: { ...process.env, ...FREE_PORTS }, stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    const listening = new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (output.includes('"event":"listening"')) resolve();
      });
      child.once('exit', (code) => reject(new Error(`exited early with ${String(code)}: ${output}`)));
    });
    await listening;
    child.removeAllListeners('exit');
    expect(output).not.toContain('0.0.0.0');
    child.kill('SIGTERM');
    const [code] = await once(child, 'exit');
    expect(code).toBe(0);
  }, 60_000);

  it('exits non-zero, saying why, when its settings are wrong', async () => {
    const child = spawn(process.execPath, ['src/main.ts'], { cwd: ROOT, env: { ...process.env, CORE_ADDRESS: '0.0.0.0' }, stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    const [code] = await once(child, 'exit');
    expect(code).toBe(1);
    expect(output).toContain('start.failed');
  }, 60_000);
});
