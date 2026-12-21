// The E2B workshop provider (spec §5.4), against a local fake of the E2B SDK: the shared workshop
// contract (workshop-contract.ts, the one the Docker provider passes), then what only E2B has:
// the sandbox is created with no public traffic and the private ranges denied, carries no
// secret of ours, dies by itself, is found by the janitor only through our own labels, and is
// reached at a public https door with its traffic token.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createE2bWorkshopProvider, doorsAt, publicBase, PRIVATE_EGRESS_DENY, type E2bWorkshopProvider } from '../../src/modules/studio/infra/workshop/e2b/provider.ts';
import type { CreateWorkshopOptions, Workshop } from '../../src/modules/studio/domain/workshop.ts';
import { FAKE_TRAFFIC_TOKEN, FakeE2b } from '../support/fake-e2b.ts';
import { describeWorkshopContract, type ContractSubject } from './workshop-contract.ts';

const root = mkdtempSync(join(tmpdir(), 'arabfy-fake-e2b-'));
const sdk = new FakeE2b();
let ownerCount = 0;

afterAll(async () => {
  await sdk.dispose();
  rmSync(root, { recursive: true, force: true });
});

function build(owner: string, extra: Partial<Parameters<typeof createE2bWorkshopProvider>[0]> = {}): { provider: E2bWorkshopProvider; workDir: string } {
  ownerCount += 1;
  const workDir = join(root, `work-${String(ownerCount)}`);
  return { provider: createE2bWorkshopProvider({ sdk, template: 'tpl-workshop', publicBaseUrl: 'https://arabfy.example/', owner, workDir, graceMs: 3000, ...extra }), workDir };
}

function subjectFor(owner: string): ContractSubject {
  const { provider, workDir } = build(owner);
  const made: Workshop[] = [];
  return {
    workDir,
    uid: String(process.getuid?.() ?? 0),
    urlPattern: /^http:\/\/127\.0\.0\.1:8123$/u,
    async create(over: Partial<CreateWorkshopOptions> = {}) {
      const ws = await provider.create({ jobId: 'job-e2b', storeId: 'store-test', env: {}, ...over });
      made.push(ws);
      return ws;
    },
    async killAll() {
      await Promise.all(made.splice(0).map((w) => w.kill()));
    },
    sweep: (options) => provider.sweep(options),
    other: () => subjectFor(`${owner}-other`),
    exists: (workshop) => Promise.resolve(sdk.boxes.get(workshop.id)?.alive === true),
  };
}

describe('the E2B provider passes the workshop contract', () => {
  describeWorkshopContract(subjectFor('contract'));
});

describe('what the sandbox is created with', () => {
  let setup: ReturnType<typeof build>;
  beforeEach(() => {
    setup = build('wall');
    sdk.created.length = 0;
  });

  it('has no public traffic, denies the private ranges, keeps the internet open for the doors, and dies by itself', async () => {
    const ws = await setup.provider.create({ jobId: 'job-1', storeId: 'store-1', env: { ARABFY_TOKEN: 'job-token' } });
    const [made] = sdk.created;
    expect(made?.publicTraffic).toBe(false);
    expect(made?.internet).toBe(true);
    expect(made?.denyOut).toEqual(PRIVATE_EGRESS_DENY);
    expect(PRIVATE_EGRESS_DENY).toEqual(expect.arrayContaining(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16']));
    expect(made?.template).toBe('tpl-workshop');
    expect(made?.lifetimeMs).toBe(40 * 60_000);
    await ws.kill();
  });

  it('carries exactly the caller’s environment and a home: no key of ours', async () => {
    const ws = await setup.provider.create({ jobId: 'job-2', storeId: 'store-1', env: { ARABFY_TOKEN: 'job-token' } });
    const [made] = sdk.created;
    expect(made?.env).toEqual({ HOME: setup.workDir, TMPDIR: '/tmp', ARABFY_TOKEN: 'job-token' });
    expect(JSON.stringify(made)).not.toMatch(/E2B_API_KEY|OPENROUTER|FAL_API_KEY|secret/iu);
    await ws.kill();
  });

  it('labels the sandbox with its owner and the job, so only its own janitor finds it', async () => {
    const ws = await setup.provider.create({ jobId: 'job-3', storeId: 'store-9', env: {} });
    expect(sdk.created[0]?.metadata).toMatchObject({ arabfy_workshop: 'true', arabfy_owner: 'wall', arabfy_job: 'job-3', arabfy_store: 'store-9' });
    await ws.kill();
  });

  it('refuses limits that are not positive, and creates nothing', async () => {
    await expect(setup.provider.create({ jobId: 'j', storeId: 's', env: {}, limits: { memoryMb: 0, cpus: 1, pids: 1, diskMb: 1 } })).rejects.toThrow(/positive/u);
    expect(sdk.created).toEqual([]);
  });

  it('wants an https door, except on this machine', () => {
    expect(() => publicBase('http://arabfy.example')).toThrow(/https/u);
    expect(publicBase('https://arabfy.example/')).toBe('https://arabfy.example');
    expect(publicBase('http://127.0.0.1:8092')).toBe('http://127.0.0.1:8092');
  });
});

describe('how the sandbox reaches the platform, and the platform the sandbox', () => {
  it('is told the public relay and tool door urls, which replace the private address and ports', async () => {
    const { provider } = build('doors');
    const ws = await provider.create({ jobId: 'j', storeId: 's', env: {} });
    expect(ws.doors).toEqual({ relayUrl: 'https://arabfy.example/_workshop/relay/v1', toolsUrl: 'https://arabfy.example/_workshop/tools' });
    expect(ws.doors).toEqual(doorsAt('https://arabfy.example'));
    await ws.kill();
  });

  it('hands the platform the sandbox’s traffic token to send with every request to its ports', async () => {
    const { provider } = build('reach');
    const ws = await provider.create({ jobId: 'j', storeId: 's', env: {} });
    expect(ws.reachHeaders).toEqual({ 'e2b-traffic-access-token': FAKE_TRAFFIC_TOKEN });
    await ws.kill();
  });
});

describe('limits the provider enforces itself', () => {
  it('keeps at most maxOutputBytes of each stream, and says so', async () => {
    const { provider } = build('output', { maxOutputBytes: 1000 });
    const ws = await provider.create({ jobId: 'j', storeId: 's', env: {} });
    const r = await ws.exec(['sh', '-c', 'head -c 100000 /dev/zero | tr "\\0" x; head -c 100000 /dev/zero | tr "\\0" y >&2']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.length).toBeLessThan(1100);
    expect(r.stdout).toContain('[output truncated]');
    expect(r.stderr).toContain('[output truncated]');
    await ws.kill();
  });

  it('gives a program with no named limit the sandbox’s own lifetime, and cuts it there', async () => {
    const { provider } = build('lifetime', { lifetimeMs: 1500, graceMs: 2000 });
    const ws = await provider.create({ jobId: 'j', storeId: 's', env: {} });
    const started = Date.now();
    const r = await ws.exec(['sh', '-c', 'sleep 30']);
    expect(r.exitCode).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(10_000);
    await ws.kill();
  });

  it('an exit of 137 that the program chose is an exit code, not a timeout', async () => {
    const { provider } = build('exit137');
    const ws = await provider.create({ jobId: 'j', storeId: 's', env: {} });
    expect((await ws.exec(['sh', '-c', 'exit 137'], { timeoutMs: 20_000 })).exitCode).toBe(137);
    await ws.kill();
  });

  it('kill removes the sandbox, once, and asking again asks the sandbox nothing', async () => {
    const { provider } = build('kill');
    const ws = await provider.create({ jobId: 'j', storeId: 's', env: {} });
    const box = sdk.box(ws.id);
    await ws.kill();
    expect(box.alive).toBe(false);
    const before = box.commands.length;
    await ws.kill();
    await expect(ws.exec(['true'])).rejects.toThrow(/killed/u);
    expect(box.commands.length).toBe(before);
  });
});

describe('the janitor', () => {
  it('kills only sandboxes that carry its owner’s labels, even when the account has others and the listing ignores the filter', async () => {
    const mine = build('janitor-a');
    const theirs = build('janitor-b');
    const a = await mine.provider.create({ jobId: 'a', storeId: 's', env: {} });
    const b = await theirs.provider.create({ jobId: 'b', storeId: 's', env: {} });
    // Another product on the same account: a sandbox with no labels of ours.
    const stranger = await sdk.create({ template: 'sawiha', lifetimeMs: 1000, metadata: { app: 'sawiha' }, env: {}, internet: true, publicTraffic: false, denyOut: [] });
    // A listing that returns everything, as a buggy or changed API might.
    const everything = sdk.list.bind(sdk);
    sdk.list = async () => everything({});
    try {
      expect(await mine.provider.sweep()).toBe(1);
    } finally {
      sdk.list = everything;
    }
    expect(sdk.boxes.get(a.id)?.alive).toBe(false);
    expect(sdk.boxes.get(b.id)?.alive).toBe(true);
    expect(sdk.boxes.get(stranger.id)?.alive).toBe(true);
    expect(sdk.killed).not.toContain(stranger.id);
    await theirs.provider.sweep();
    await stranger.kill();
  });

  it('spares sandboxes younger than the cutoff', async () => {
    let clock = 1_000_000;
    sdk.now = () => clock;
    const { provider } = build('janitor-age', { now: () => clock });
    await provider.create({ jobId: 'old', storeId: 's', env: {} });
    clock += 10 * 60_000;
    await provider.create({ jobId: 'young', storeId: 's', env: {} });
    expect(await provider.sweep({ olderThanMs: 5 * 60_000 })).toBe(1);
    expect(await provider.sweep()).toBe(1);
    sdk.now = () => Date.now();
  });
});
