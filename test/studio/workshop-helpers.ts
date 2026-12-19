// Shared by the workshop tests: a provider whose containers carry a unique
// owner label (so a janitor sweep touches only this file's containers), and
// small probes that run from inside a workshop.
import { randomBytes } from 'node:crypto';
import { createDockerApi } from '../../src/modules/studio/infra/workshop/docker-api.ts';
import { createDockerWorkshopProvider } from '../../src/modules/studio/infra/workshop/provider.ts';
import type { DockerWorkshopProvider } from '../../src/modules/studio/infra/workshop/provider.ts';
import type { CreateWorkshopOptions, ExecOptions, ExecResult, Workshop } from '../../src/modules/studio/domain/workshop.ts';

export const IMAGE = process.env['WORKSHOP_TEST_IMAGE'] ?? 'node:24-slim';
export const SOCKET = '/var/run/docker.sock';
export const docker = createDockerApi({ socketPath: SOCKET });

export interface TestProvider {
  readonly provider: DockerWorkshopProvider;
  readonly owner: string;
  create(over?: Partial<CreateWorkshopOptions>): Promise<Workshop>;
  /** Kills every workshop this helper made and not yet killed (for afterEach). */
  killAll(): Promise<void>;
}

export function testProvider(label: string): TestProvider {
  const owner = `test-${label}-${randomBytes(4).toString('hex')}`;
  const provider = createDockerWorkshopProvider({ image: IMAGE, owner });
  const made: Workshop[] = [];
  return {
    provider,
    owner,
    async create(over = {}) {
      const workshop = await provider.create({ jobId: `job-${label}`, storeId: 'store-test', env: {}, ...over });
      made.push(workshop);
      return workshop;
    },
    async killAll() {
      await Promise.all(made.splice(0).map((w) => w.kill()));
    },
  };
}

export function sh(workshop: Workshop, script: string, options?: ExecOptions): Promise<ExecResult> {
  return workshop.exec(['sh', '-c', script], options);
}

const PROBE = `
const net = require('net');
const [host, port, ms] = process.argv.slice(1);
const done = (message) => { console.log(message); process.exit(0); };
const socket = net.connect({ host, port: Number(port) });
socket.setTimeout(Number(ms), () => done('timeout'));
socket.on('connect', () => done('connected'));
socket.on('error', (error) => done('error:' + error.code));
`;

/** Opens a TCP connection from inside the workshop. Prints "connected", "timeout" or "error:<code>". */
export async function probe(workshop: Workshop, host: string, port: number, timeoutMs = 3000): Promise<string> {
  const result = await workshop.exec(['node', '-e', PROBE, host, String(port), String(timeoutMs)], { timeoutMs: timeoutMs + 10_000 });
  return result.stdout.trim() || `no-output:${result.stderr.trim()}`;
}

const LOOKUP = `
require('dns').promises.lookup(process.argv[1]).then(
  (r) => console.log('resolved:' + r.address),
  (e) => console.log('error:' + e.code),
);
`;

/** Resolves a name from inside the workshop. Prints "resolved:<ip>" or "error:<code>". */
export async function lookup(workshop: Workshop, name: string): Promise<string> {
  const result = await workshop.exec(['node', '-e', LOOKUP, name], { timeoutMs: 20_000 });
  return result.stdout.trim() || `no-output:${result.stderr.trim()}`;
}
