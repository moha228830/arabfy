// The workshop provider contract (spec §12.3, §5.4), against real Docker
// containers: what runs, what is written and read, what is walked, and that
// nothing is left behind.
import { hostname } from 'node:os';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { docker, sh, testProvider, IMAGE } from './workshop-helpers.ts';
import { createDockerWorkshopProvider } from '../../src/modules/studio/infra/workshop/provider.ts';
import { DockerError } from '../../src/modules/studio/infra/workshop/docker-api.ts';

// Real containers: slower than the default when the machine is busy.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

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

describe('exec', () => {
  it('runs a program as a non-root user and returns stdout, stderr and the exit code', async () => {
    const ws = await t.create();
    const ok = await ws.exec(['node', '-e', 'console.log("out"); console.error("err")']);
    expect(ok).toEqual({ exitCode: 0, stdout: 'out\n', stderr: 'err\n' });
    expect((await sh(ws, 'exit 7')).exitCode).toBe(7);
    expect((await sh(ws, 'id -u')).stdout.trim()).toBe('1000');
    await ws.kill();
  });

  it('passes env (container and per call) and cwd, and does not use a shell for argv', async () => {
    const ws = await t.create({ env: { DOOR_TOKEN: 'tok-1' } });
    const r = await ws.exec(['node', '-e', 'console.log(process.env.DOOR_TOKEN, process.env.EXTRA, process.cwd())'], { env: { EXTRA: 'x y' }, cwd: '/tmp' });
    expect(r.stdout.trim()).toBe('tok-1 x y /tmp');
    const literal = await ws.exec(['echo', '$HOME; echo injected']);
    expect(literal.stdout.trim()).toBe('$HOME; echo injected');
    await ws.kill();
  });

  it('stops a program at the timeout, with everything it started', async () => {
    const ws = await t.create();
    const started = Date.now();
    const r = await sh(ws, 'sleep 41 & sleep 42; echo never', { timeoutMs: 700 });
    expect(r.exitCode).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(30_000); // well under the 40+ s the program would run: the stop worked
    await new Promise((resolve) => setTimeout(resolve, 300));
    const left = await sh(ws, 'for f in /proc/[0-9]*/cmdline; do tr "\\0" " " < "$f"; echo; done');
    expect(left.stdout).not.toMatch(/sleep 4[12]/u);
    // The workshop still works afterwards.
    expect((await sh(ws, 'echo alive')).stdout.trim()).toBe('alive');
    await ws.kill();
  });

  it('stops a program when the signal aborts, and rejects', async () => {
    const ws = await t.create();
    const controller = new AbortController();
    setTimeout(() => { controller.abort(); }, 400);
    const started = Date.now();
    await expect(sh(ws, 'sleep 43', { signal: controller.signal })).rejects.toThrow(/abort/iu);
    expect(Date.now() - started).toBeLessThan(30_000); // well under the 40+ s the program would run: the stop worked
    await new Promise((resolve) => setTimeout(resolve, 300));
    const left = await sh(ws, 'for f in /proc/[0-9]*/cmdline; do tr "\\0" " " < "$f"; echo; done');
    expect(left.stdout).not.toMatch(/sleep 43/u);
    await expect(sh(ws, 'true', { signal: AbortSignal.abort() })).rejects.toThrow();
    await ws.kill();
  });

  it('starts a background program and returns at once; the platform reaches its server', async () => {
    const ws = await t.create();
    const server = 'require("http").createServer((q, s) => s.end("hello from the workshop")).listen(8123, "0.0.0.0")';
    const r = await ws.exec(['node', '-e', server], { background: true });
    expect(r.exitCode).toBeUndefined();
    const url = await ws.urlFor(8123);
    expect(url).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:8123$/u);
    let body = '';
    for (let attempt = 0; attempt < 40 && body === ''; attempt++) {
      body = await fetch(url).then((res) => res.text(), () => '');
      if (body === '') await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(body).toBe('hello from the workshop');
    await ws.kill();
  });
});

describe('files', () => {
  it('writes and reads text, Arabic text and bytes, creating folders and replacing files', async () => {
    const ws = await t.create();
    await ws.writeFile('/work/a/b/c.txt', 'مرحبا بالعالم');
    expect(new TextDecoder().decode(await ws.readFile('/work/a/b/c.txt', 100))).toBe('مرحبا بالعالم');
    const bytes = Uint8Array.from([0, 255, 1, 254, 10, 13]);
    await ws.writeFile('/work/bin.dat', bytes);
    expect(await ws.readFile('/work/bin.dat', 6)).toEqual(bytes);
    await ws.writeFile('/work/bin.dat', 'second');
    expect(new TextDecoder().decode(await ws.readFile('/work/bin.dat', 100))).toBe('second');
    await ws.writeFile('/work/empty', '');
    expect((await ws.readFile('/work/empty', 1)).byteLength).toBe(0);
    // Written files belong to the workshop's user, so a program there can change them.
    expect((await sh(ws, 'echo more >> /work/a/b/c.txt && stat -c %u /work/a/b/c.txt')).stdout.trim()).toBe('1000');
    await ws.kill();
  });

  it('refuses to read more than maxBytes, and stops while reading', async () => {
    const ws = await t.create();
    await ws.writeFile('/work/f.txt', 'x'.repeat(1000));
    expect((await ws.readFile('/work/f.txt', 1000)).byteLength).toBe(1000);
    await expect(ws.readFile('/work/f.txt', 999)).rejects.toThrow(/larger than 999/u);
    expect((await sh(ws, 'head -c 30000000 /dev/zero > /work/big')).exitCode).toBe(0);
    await expect(ws.readFile('/work/big', 1000)).rejects.toThrow(/larger than 1000/u);
    await expect(ws.readFile('/work/missing', 10)).rejects.toThrow(DockerError);
    await expect(ws.readFile('/work', 10)).rejects.toThrow(/not a regular file/u);
    await expect(ws.readFile('relative/path', 10)).rejects.toThrow(/absolute/u);
    await ws.kill();
  });

  it('does not read through a symlink: the link is not a regular file', async () => {
    const ws = await t.create();
    await sh(ws, 'ln -s /etc/passwd /work/passwd-link');
    await expect(ws.readFile('/work/passwd-link', 100_000)).rejects.toThrow();
    await ws.kill();
  });

  it('walks with lstat semantics: links are listed, never followed; entries are capped', async () => {
    const ws = await t.create();
    await sh(ws, 'mkdir -p /work/t/d/e && echo hi > /work/t/f.txt && echo hello > /work/t/d/e/g.txt && ln -s /etc /work/t/dirlink && ln -s f.txt /work/t/filelink && mkfifo /work/t/pipe');
    const entries = await ws.walk('/work/t', 100);
    const byPath = Object.fromEntries(entries.map((e) => [e.path, e]));
    expect(Object.keys(byPath).toSorted()).toEqual(['d', 'd/e', 'd/e/g.txt', 'dirlink', 'f.txt', 'filelink', 'pipe']);
    expect(byPath['f.txt']).toEqual({ path: 'f.txt', kind: 'file', size: 3 });
    expect(byPath['d']?.kind).toBe('dir');
    expect(byPath['dirlink']?.kind).toBe('symlink');
    expect(byPath['filelink']?.kind).toBe('symlink');
    expect(byPath['pipe']?.kind).toBe('other');
    await expect(ws.walk('/work/t', 3)).rejects.toThrow(/more than 3 entries/u);
    await expect(ws.walk('/work/t/f.txt', 10)).rejects.toThrow(/not a directory/u);
    await expect(ws.walk('/work/t/dirlink', 10)).rejects.toThrow(/not a directory/u);
    await expect(ws.walk('/work/missing', 10)).rejects.toThrow(DockerError);
    await ws.kill();
  });
});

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

  it('refuses an image that is not on the machine, and bad env names', async () => {
    const missing = createDockerWorkshopProvider({ image: 'arabfy-no-such-image:0', owner: t.owner });
    await expect(missing.create({ jobId: 'j', storeId: 's', env: {} })).rejects.toThrow(/not on this machine/u);
    await expect(t.create({ env: { 'A=B': 'x' } })).rejects.toThrow(/bad environment/u);
    expect(await docker.list([`arabfy.owner=${t.owner}`, 'arabfy.job=j'])).toEqual([]);
  });
});

describe('kill and the janitor', () => {
  it('kills idempotently, and a killed workshop answers nothing', async () => {
    const ws = await t.create();
    await ws.kill();
    await ws.kill();
    await expect(docker.inspect(ws.id)).rejects.toThrow(DockerError);
    await expect(sh(ws, 'true')).rejects.toThrow(/killed/u);
    await expect(ws.readFile('/work/x', 1)).rejects.toThrow(/killed/u);
  });

  it('sweeps its own leftovers and nobody else’s', async () => {
    const other = testProvider('provider-other');
    const a1 = await t.create();
    const a2 = await t.create();
    const b1 = await other.create();
    expect(await t.provider.sweep({ olderThanMs: 3_600_000 })).toBe(0);
    expect(await t.provider.sweep()).toBe(2);
    await expect(docker.inspect(a1.id)).rejects.toThrow(DockerError);
    await expect(docker.inspect(a2.id)).rejects.toThrow(DockerError);
    expect((await docker.inspect(b1.id)).State?.Running).toBe(true);
    expect(await other.provider.sweep()).toBe(1);
    expect(await t.provider.sweep()).toBe(0);
  });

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
