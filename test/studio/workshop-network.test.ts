// BLD-14, from inside real workshops: no internet, no host, no database; the
// two doors the platform opens on the workshop network are reachable. Also the
// limits a runaway program meets, and what else on the program's side of the
// workshop network a workshop can reach (see the notes in each test).
import { createServer, type Server } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { hostname } from 'node:os';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Workshop } from '../../src/modules/studio/domain/workshop.ts';
import { docker, lookup, probe, sh, testProvider } from './workshop-helpers.ts';

// Real containers: slower than the default when the machine is busy.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const t = testProvider('network');
let ws: Workshop;
const servers: Server[] = [];
const accepted = new Map<string, number>();
const ownPorts = new Set<number>();

function listen(host: string, name: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      accepted.set(name, (accepted.get(name) ?? 0) + 1);
      socket.on('error', () => undefined);
      socket.end('ok');
    });
    server.once('error', reject);
    server.listen(0, host, () => {
      servers.push(server);
      const address = server.address();
      if (address === null || typeof address === 'string') reject(new Error('no port'));
      else {
        ownPorts.add(address.port);
        resolve(address.port);
      }
    });
  });
}

const platformIp = (): string => new URL(ws.platformAddress).hostname;

beforeAll(async () => {
  ws = await t.create();
});

afterAll(async () => {
  for (const server of servers) server.close();
  await t.provider.sweep();
});

describe('what a workshop cannot reach', () => {
  it('has no way to the internet: not by address and not by name', async () => {
    expect(await probe(ws, '1.1.1.1', 443)).not.toBe('connected');
    expect(await probe(ws, '8.8.8.8', 53)).not.toBe('connected');
    expect(await lookup(ws, 'example.com')).toMatch(/^error:/u);
    expect(await probe(ws, 'example.com', 443)).toMatch(/^error:|^timeout/u);
  });

  it('cannot reach the host machine', async () => {
    expect(await lookup(ws, 'host.docker.internal')).toMatch(/^error:/u);
    // The address Docker Desktop gives the host to containers, when this one has it.
    const hostAddress = await dnsLookup('host.docker.internal').then((r) => r.address, () => undefined);
    const network = await docker.inspect(ws.id);
    const gateway = Object.values(network.NetworkSettings.Networks)[0]?.Gateway ?? '';
    const targets = [hostAddress, gateway].filter((a): a is string => a !== undefined && a !== '');
    for (const target of targets) {
      for (const port of [22, 80, 443, 2375, 2376, 5432]) {
        expect(await probe(ws, target, port, 1500), `${target}:${port}`).not.toBe('connected');
      }
    }
  });

  it('cannot reach Postgres, by name or by its address on the core network', async () => {
    const dbHost = process.env['PGHOST'] ?? 'db';
    const dbAddress = (await dnsLookup(dbHost)).address;
    // Control: the program itself reaches it, so a failure below is isolation, not a down database.
    const control = await new Promise<string>((resolve) => {
      import('node:net').then(({ connect }) => {
        const socket = connect({ host: dbAddress, port: 5432, timeout: 3000 });
        socket.on('connect', () => { socket.destroy(); resolve('connected'); });
        socket.on('error', () => { resolve('error'); });
        socket.on('timeout', () => { socket.destroy(); resolve('timeout'); });
      }, () => { resolve('import'); });
    });
    expect(control).toBe('connected');
    expect(await lookup(ws, dbHost)).toMatch(/^error:/u);
    expect(await probe(ws, `${dbHost}:5432`, 5432, 1500)).toMatch(/^error:/u);
    expect(await probe(ws, dbAddress, 5432, 2000)).not.toBe('connected');
  });
});

describe('what a workshop can reach: the two doors', () => {
  it('reaches two servers the platform opens on its address on the workshop network', async () => {
    const ip = platformIp();
    const relay = await listen(ip, 'relay');
    const tools = await listen(ip, 'tools');
    expect(await probe(ws, ip, relay)).toBe('connected');
    expect(await probe(ws, ip, tools)).toBe('connected');
    expect(accepted.get('relay')).toBe(1);
    expect(accepted.get('tools')).toBe(1);
  });
});

describe('what else the program exposes on the workshop network', () => {
  it('reaches any port the program listens on at the workshop address or on all addresses', async () => {
    const ip = platformIp();
    const everywhere = await listen('0.0.0.0', 'everywhere');
    const specific = await listen(ip, 'specific');
    expect(await probe(ws, ip, everywhere)).toBe('connected');
    expect(await probe(ws, ip, specific)).toBe('connected');
  });

  it('cannot reach a port the program binds to its core-network address only', async () => {
    const self = await docker.inspect(hostname());
    const coreEntry = Object.entries(self.NetworkSettings.Networks).find(([name]) => !name.startsWith('arabfy-ws-'));
    expect(coreEntry).toBeDefined();
    const coreIp = coreEntry?.[1].IPAddress ?? '';
    const port = await listen(coreIp, 'core-only');
    // The workshop reaches the program only at its workshop address, where nothing listens on this port.
    const result = await probe(ws, platformIp(), port, 2000);
    expect(result).toMatch(/^error:ECONNREFUSED/u);
    // And the core address is not routable from the workshop at all.
    expect(await probe(ws, coreIp, port, 2000)).not.toBe('connected');
    expect(accepted.get('core-only')).toBeUndefined();
  });

  it('lists every port the program listens on (those on 0.0.0.0 are open to workshops)', () => {
    const listening: string[] = [];
    const open: number[] = [];
    for (const line of readFileSync('/proc/net/tcp', 'utf8').split('\n').slice(1)) {
      const fields = line.trim().split(/\s+/u);
      if (fields[3] === '0A' && fields[1] !== undefined) {
        const [addr, port] = fields[1].split(':');
        const number = Number.parseInt(port ?? '0', 16);
        listening.push(`${addr}:${number}`);
        // 127.x.x.x is loopback (Docker's own DNS at 127.0.0.11): not on the workshop network.
        if (!(addr ?? '').endsWith('007F')) open.push(number);
      }
    }
    console.info(`[workshop-network] program listening sockets: ${listening.join(', ') || '(none)'}`);
    // Only the test servers opened above listen beyond loopback.
    expect(open.filter((p) => !ownPorts.has(p))).toEqual([]);
  });

  // Each workshop has its own internal network, so a neighbour is not reachable.
  it('cannot reach another workshop', async () => {
    const other = await t.create();
    await other.exec(['node', '-e', 'require("net").createServer((s) => s.end("x")).listen(9100, "0.0.0.0")'], { background: true });
    // Control: the server is up, and reachable from inside its own workshop.
    let local = 'error:';
    for (let attempt = 0; attempt < 30 && local !== 'connected'; attempt++) {
      local = await probe(other, '127.0.0.1', 9100, 1500);
      if (local !== 'connected') await new Promise((resolve) => setTimeout(resolve, 150));
    }
    expect(local).toBe('connected');
    const url = new URL(await other.urlFor(9100));
    expect(await probe(ws, url.hostname, 9100, 2500)).not.toBe('connected');
    await other.kill();
  });
});

describe('limits', () => {
  it('stops a process that forks past the process limit', async () => {
    const small = await t.create({ limits: { memoryMb: 256, cpus: 1, pids: 24, diskMb: 32 } });
    const script = `
const { spawn } = require('child_process');
let ok = 0, failed = 0, kids = [];
for (let i = 0; i < 80; i++) {
  const child = spawn('sleep', ['30']);
  child.on('spawn', () => { ok++; });
  child.on('error', () => { failed++; });
  kids.push(child);
}
setTimeout(() => { console.log(JSON.stringify({ ok, failed })); kids.forEach((k) => k.kill('SIGKILL')); process.exit(0); }, 2500);
`;
    const r = await small.exec(['node', '-e', script], { timeoutMs: 20_000 });
    const counts = z.object({ ok: z.number(), failed: z.number() }).parse(JSON.parse(r.stdout.trim()));
    expect(counts.failed).toBeGreaterThan(0);
    expect(counts.ok).toBeLessThan(24);
    await small.kill();
  });

  it('kills a process that allocates past the memory limit', async () => {
    const small = await t.create({ limits: { memoryMb: 128, cpus: 1, pids: 100, diskMb: 32 } });
    const script = `
const keep = [];
for (let i = 0; i < 60; i++) { keep.push(Buffer.alloc(10 * 1024 * 1024, 1)); }
console.log('survived');
`;
    const r = await small.exec(['node', '-e', script], { timeoutMs: 30_000 });
    expect(r.stdout).not.toContain('survived');
    expect(r.exitCode).not.toBe(0);
    // The workshop itself is still there for the next command.
    expect((await sh(small, 'echo alive')).stdout.trim()).toBe('alive');
    await small.kill();
  });
});
