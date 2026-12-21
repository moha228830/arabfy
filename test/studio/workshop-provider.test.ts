// The Docker workshop provider (spec §12.3, §5.4), against real containers: the shared
// contract (workshop-contract.ts) and what only a container has (its wall settings, its
// private network, the janitor's networks).
import { hostname } from 'node:os';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { docker, sh, testProvider, IMAGE, type TestProvider } from './workshop-helpers.ts';
import { describeWorkshopContract, type ContractSubject } from './workshop-contract.ts';
import { createDockerWorkshopProvider } from '../../src/modules/studio/infra/workshop/provider.ts';
import { DockerError } from '../../src/modules/studio/infra/workshop/docker-api.ts';

// Real containers: slower than the default when the machine is busy.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

/** The Docker provider, as the shared contract sees it. */
function dockerSubject(provider: TestProvider): ContractSubject {
  return {
    workDir: '/work',
    uid: '1000',
    urlPattern: /^http:\/\/\d+\.\d+\.\d+\.\d+:8123$/u,
    create: (over) => provider.create(over),
    killAll: () => provider.killAll(),
    sweep: (options) => provider.provider.sweep(options),
    other: () => dockerSubject(testProvider('provider-other')),
    exists: (workshop) => docker.inspect(workshop.id).then(() => true, () => false),
  };
}

const t = testProvider('provider');

afterEach(async () => {
  await t.killAll();
});

afterAll(async () => {
  await t.provider.sweep();
  expect(await docker.list([`arabfy.owner=${t.owner}`])).toEqual([]);
  expect((await docker.listNetworks([`arabfy.owner=${t.owner}`])).map((n) => n.Name)).toEqual([]);
  expect(await docker.listVolumes([`arabfy.owner=${t.owner}`])).toEqual([]);
});

describeWorkshopContract(dockerSubject(t));

describe('container rules', () => {
  it('has the wall settings spec §12.3 asks for', async () => {
    const ws = await t.create({ limits: { memoryMb: 512, cpus: 0.5, pids: 100, diskMb: 64 } });
    const info = await docker.inspect(ws.id);
    const own = Object.keys(info.NetworkSettings.Networks);
    expect(own).toHaveLength(1);
    const net = await docker.inspectNetwork(own[0] ?? '');
    expect(net.Internal).toBe(true);
    expect(net.Labels?.['arabfy.owner']).toBe(t.owner);
    // Only the workshop and the platform are on it.
    expect(Object.keys(net.Containers ?? {}).toSorted()).toEqual([ws.id, (await docker.inspect(hostname())).Id].toSorted());
    expect(info.Config.User).toBe('1000:1000');
    expect(info.HostConfig.CapDrop).toEqual(['ALL']);
    expect(info.HostConfig.CapAdd ?? []).toEqual([]);
    expect(info.HostConfig.SecurityOpt).toEqual(['no-new-privileges']);
    expect(info.HostConfig.Privileged).toBe(false);
    expect(info.HostConfig.Binds ?? []).toEqual([]);
    expect(info.HostConfig.Mounts?.map((m) => [m.Type, m.Target])).toEqual([['volume', '/work']]);
    expect(info.HostConfig.PublishAllPorts).toBe(false);
    expect(Object.keys(info.HostConfig.PortBindings ?? {})).toEqual([]);
    expect(info.HostConfig.ReadonlyRootfs).toBe(true);
    expect(info.HostConfig.Memory).toBe(512 * 1024 * 1024);
    expect(info.HostConfig.MemorySwap).toBe(512 * 1024 * 1024);
    expect(info.HostConfig.NanoCpus).toBe(5e8);
    expect(info.HostConfig.PidsLimit).toBe(100);
    expect(info.Config.Labels?.['arabfy.workshop']).toBe('true');
    expect(info.Config.Labels?.['arabfy.owner']).toBe(t.owner);
    expect(info.Config.Labels?.['arabfy.job']).toBe('job-provider');
    // What the kernel says, not only what was asked for.
    expect((await sh(ws, 'grep CapEff /proc/self/status')).stdout).toMatch(/CapEff:\s+0+\s/u);
    expect((await sh(ws, 'grep NoNewPrivs /proc/self/status')).stdout).toMatch(/NoNewPrivs:\s+1/u);
    expect((await sh(ws, 'touch /etc/forbidden')).exitCode).not.toBe(0);
    expect((await sh(ws, 'touch /work/allowed')).exitCode).toBe(0);
    await ws.kill();
  });

  it('enforces the disk limit on the work directory', async () => {
    const ws = await t.create({ limits: { memoryMb: 256, cpus: 1, pids: 100, diskMb: 16 } });
    const r = await sh(ws, 'head -c 40000000 /dev/zero > /work/big 2>&1; echo "exit=$?"; stat -c %s /work/big');
    expect(r.stdout).not.toContain('exit=0');
    expect(Number(r.stdout.trim().split('\n').at(-1))).toBeLessThanOrEqual(16 * 1024 * 1024);
    await ws.kill();
  });

  it('refuses an image that is not on the machine', async () => {
    const missing = createDockerWorkshopProvider({ image: 'arabfy-no-such-image:0', owner: t.owner });
    await expect(missing.create({ jobId: 'j', storeId: 's', env: {} })).rejects.toThrow(/not on this machine/u);
    expect(await docker.list([`arabfy.owner=${t.owner}`, 'arabfy.job=j'])).toEqual([]);
  });
});

describe('networks and the janitor', () => {
  it('reports the platform address on the workshop\'s own network', async () => {
    const ws = await t.create();
    expect(ws.platformAddress).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+$/u);
    const self = await docker.inspect(hostname());
    const own = Object.keys((await docker.inspect(ws.id)).NetworkSettings.Networks)[0] ?? '';
    expect(`http://${self.NetworkSettings.Networks[own]?.IPAddress}`).toBe(ws.platformAddress);
  });

  it('leaves no network behind when a workshop is killed, and the platform leaves it too', async () => {
    const ws = await t.create();
    const own = Object.keys((await docker.inspect(ws.id)).NetworkSettings.Networks)[0] ?? '';
    expect(Object.keys((await docker.inspect(hostname())).NetworkSettings.Networks)).toContain(own);
    await ws.kill();
    await ws.kill();
    await expect(docker.inspectNetwork(own)).rejects.toThrow(DockerError);
    expect(Object.keys((await docker.inspect(hostname())).NetworkSettings.Networks)).not.toContain(own);
  });

  it('the janitor removes leftover networks and disconnects the platform first', async () => {
    const ws = await t.create();
    const own = Object.keys((await docker.inspect(ws.id)).NetworkSettings.Networks)[0] ?? '';
    expect(await t.provider.sweep()).toBe(1);
    await expect(docker.inspectNetwork(own)).rejects.toThrow(DockerError);
    expect(Object.keys((await docker.inspect(hostname())).NetworkSettings.Networks)).not.toContain(own);
    // A network whose container was never made.
    await docker.createNetwork(`arabfy-ws-${t.owner}-orphan`, { 'arabfy.workshop': 'true', 'arabfy.owner': t.owner });
    expect((await docker.listNetworks([`arabfy.owner=${t.owner}`])).length).toBe(1);
    await t.provider.sweep();
    expect(await docker.listNetworks([`arabfy.owner=${t.owner}`])).toEqual([]);
  });

  it('carves a /29 per workshop from a subnet pool when one is given', async () => {
    const pooled = createDockerWorkshopProvider({ image: IMAGE, owner: t.owner, subnetPool: '10.213.0.0/16' });
    const a = await pooled.create({ jobId: 'pool-a', storeId: 's', env: {} });
    const b = await pooled.create({ jobId: 'pool-b', storeId: 's', env: {} });
    for (const ws of [a, b]) {
      const net = Object.keys((await docker.inspect(ws.id)).NetworkSettings.Networks)[0] ?? '';
      expect(new URL(ws.platformAddress).hostname).toMatch(/^10\.213\./u);
      const subnets = (await docker.inspectNetwork(net)).IPAM?.Config?.map((c) => c.Subnet) ?? [];
      expect(subnets).toHaveLength(1);
      expect(subnets[0]).toMatch(/^10\.213\.\d+\.\d+\/29$/u);
    }
    await Promise.all([a.kill(), b.kill()]);
  });
});
