// Spec §12.5: extraction runs in a workshop with no network at all. Not the
// internet, not the host, not Postgres, and not the platform either: the
// build workshop's two doors do not exist here.
import { createServer, type Server } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createExtractWorkshopFactory, EXTRACT_OWNER_LABEL } from '../../src/modules/studio/infra/extract/index.ts';
import type { ExtractWorkshop } from '../../src/modules/studio/infra/extract/index.ts';
import { docker, EXTRACT_IMAGE } from './extract-kit.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const owner = `test-network-${Math.random().toString(16).slice(2, 10)}`;
const factory = createExtractWorkshopFactory({ image: EXTRACT_IMAGE, owner });
let ws: ExtractWorkshop;
let server: Server;
let listeningPort = 0;
let accepted = 0;

const PROBE = `
import socket, sys
host, port = sys.argv[1], int(sys.argv[2])
try:
    s = socket.create_connection((host, port), timeout=3)
    print('connected')
except OSError as e:
    print('error:' + type(e).__name__)
`;

async function probe(host: string, port: number): Promise<string> {
  const out = await ws.exec(['python3', '-I', '-c', PROBE, host, String(port)], { timeoutMs: 20_000 });
  return out.stdout.trim() || `no-output:${out.stderr.trim()}`;
}

beforeAll(async () => {
  ws = await factory.create();
  server = createServer((socket) => {
    accepted++;
    socket.on('error', () => undefined);
    socket.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  listeningPort = address.port;
});

afterAll(async () => {
  server.close();
  await ws.kill();
  await factory.sweep();
});

describe('the extraction workshop has no network at all', () => {
  it('is started with Docker network mode none and is on no network', async () => {
    const info = await docker.inspect(ws.id);
    expect(info.HostConfig.NetworkMode).toBe('none');
    const attached = Object.entries(info.NetworkSettings.Networks);
    expect(attached.every(([name, net]) => name === 'none' && net.IPAddress === '')).toBe(true);
  });

  it('has nothing but the loopback interface', async () => {
    const out = await ws.exec(['sh', '-c', 'ls /sys/class/net'], { timeoutMs: 10_000 });
    expect(out.stdout.trim()).toBe('lo');
  });

  it('cannot reach the internet, by address or by name', async () => {
    expect(await probe('1.1.1.1', 443)).toMatch(/^error:/u);
    expect(await probe('8.8.8.8', 53)).toMatch(/^error:/u);
    expect(await probe('example.com', 443)).toMatch(/^error:/u);
  });

  it('cannot reach the platform: not one address of the program that is running this test', async () => {
    const addresses = Object.values(networkInterfaces()).flatMap((list) => (list ?? []).filter((i) => !i.internal && i.family === 'IPv4').map((i) => i.address));
    expect(addresses.length).toBeGreaterThan(0);
    for (const address of addresses) expect(await probe(address, listeningPort)).toMatch(/^error:/u);
    expect(accepted).toBe(0);
  });

  it('cannot reach the host machine or the database', async () => {
    expect(await probe('host.docker.internal', 5432)).toMatch(/^error:/u);
    expect(await probe('db', 5432)).toMatch(/^error:/u);
    expect(await probe('172.17.0.1', listeningPort)).toMatch(/^error:/u);
  });

  it('is labelled, so the janitor finds it', async () => {
    const rows = await docker.list([`${EXTRACT_OWNER_LABEL}=${owner}`]);
    expect(rows.length).toBe(1);
  });
});
