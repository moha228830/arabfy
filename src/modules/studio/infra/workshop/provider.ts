// The local workshop provider (spec §5.4): one Docker container per workshop,
// started through the Engine API. It is for development and tests; deployed,
// the same port is implemented by E2B. See the container rules below: the wall
// is the security boundary, so every setting that narrows it is explicit.
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { DEFAULT_WORKSHOP_LIMITS } from '../../domain/workshop.ts';
import type { CreateWorkshopOptions, Workshop, WorkshopLimits, WorkshopProvider } from '../../domain/workshop.ts';
import { createDockerApi, DockerError } from './docker-api.ts';
import type { DockerApi } from './docker-api.ts';
import { DockerWorkshop } from './workshop.ts';

export interface DockerWorkshopProviderOptions {
  /** The workshop image: needs `sh`, `sleep`, `mkdir` and whatever the engine runs. */
  readonly image: string;
  readonly socketPath?: string;
  /**
   * An address range to carve one /29 per workshop network from, "a.b.0.0/16"
   * (8192 networks). Default: Docker picks from its own pools, which hold only a
   * few dozen networks; past that, create fails with a clear error.
   */
  readonly subnetPool?: string;
  /** Labels every container with this owner; the janitor removes only its own. */
  readonly owner?: string;
  readonly uid?: number;
  readonly gid?: number;
  /** The writable work directory, a tmpfs sized by the disk limit. */
  readonly workDir?: string;
  /** The program's own container id, to find its address on the network. Default: the hostname. */
  readonly selfContainerId?: string;
  readonly defaultLimits?: WorkshopLimits;
  readonly maxOutputBytes?: number;
}

export interface SweepOptions {
  /** Only containers older than this. Default: all of them. */
  readonly olderThanMs?: number;
}

export interface DockerWorkshopProvider extends WorkshopProvider {
  readonly workDir: string;
  /** The janitor: force-removes this owner's leftover workshops. Returns how many. */
  sweep(options?: SweepOptions): Promise<number>;
}

export const WORKSHOP_LABEL = 'arabfy.workshop';
export const OWNER_LABEL = 'arabfy.owner';

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 24);
}

function envList(env: Readonly<Record<string, string>>): string[] {
  return Object.entries(env).map(([key, value]) => {
    if (key === '' || key.includes('=') || key.includes('\0')) throw new Error(`bad environment variable name "${key}"`);
    return `${key}=${value}`;
  });
}

function limitsOf(limits: WorkshopLimits): void {
  const ok = [limits.memoryMb, limits.cpus, limits.pids, limits.diskMb].every((n) => Number.isFinite(n) && n > 0);
  if (!ok) throw new Error('workshop limits must all be positive');
}

/** Creates the workshop's network; with a pool, a random /29 in it, retrying on overlap. */
async function createNetwork(api: DockerApi, name: string, labels: Record<string, string>, pool: string | undefined): Promise<void> {
  try {
    if (pool === undefined) {
      await api.createNetwork(name, labels);
      return;
    }
    const match = /^(\d+)\.(\d+)\.0\.0\/16$/u.exec(pool);
    if (match === null) throw new Error(`subnetPool must look like "10.200.0.0/16": ${pool}`);
    for (let attempt = 0; ; attempt++) {
      const slot = Math.floor(Math.random() * 8192);
      const subnet = `${match[1]}.${match[2]}.${Math.floor(slot / 32)}.${(slot % 32) * 8}/29`;
      try {
        await api.createNetwork(name, labels, subnet);
        return;
      } catch (error) {
        const overlap = error instanceof DockerError && /overlap/iu.test(error.message);
        if (!overlap || attempt >= 12) throw error;
      }
    }
  } catch (error) {
    if (error instanceof DockerError && /fully subnetted|no available|pool/iu.test(error.message)) {
      throw new Error(`Docker has no free address range for another workshop network (${error.message}); give the provider a subnetPool, or remove unused networks`, { cause: error });
    }
    throw error;
  }
}

export function createDockerWorkshopProvider(options: DockerWorkshopProviderOptions, api: DockerApi = createDockerApi({ socketPath: options.socketPath ?? '/var/run/docker.sock' })): DockerWorkshopProvider {
  const platformContainer = options.selfContainerId ?? hostname();
  const owner = options.owner ?? 'arabfy';
  const uid = options.uid ?? 1000;
  const gid = options.gid ?? 1000;
  const workDir = options.workDir ?? '/work';
  const maxOutputBytes = options.maxOutputBytes ?? 10 * 1024 * 1024;
  const defaults = options.defaultLimits ?? DEFAULT_WORKSHOP_LIMITS;

  return {
    name: 'docker',
    workDir,

    async create(create: CreateWorkshopOptions): Promise<Workshop> {
      const limits = create.limits ?? defaults;
      limitsOf(limits);
      if (!(await api.imageExists(options.image))) {
        throw new Error(`workshop image "${options.image}" is not on this machine; pull or build it first`);
      }
      const memory = Math.floor(limits.memoryMb * 1024 * 1024);
      const name = `arabfy-ws-${slug(owner)}-${slug(create.jobId)}-${randomBytes(4).toString('hex')}`;
      const volume = name;
      const labels = {
        [WORKSHOP_LABEL]: 'true',
        [OWNER_LABEL]: owner,
        'arabfy.job': create.jobId,
        'arabfy.store': create.storeId,
      };
      const body = {
        Image: options.image,
        User: `${uid}:${gid}`,
        Cmd: ['sleep', 'infinity'],
        WorkingDir: workDir,
        Env: [`HOME=${workDir}`, 'TMPDIR=/tmp', ...envList(create.env)],
        Tty: false,
        OpenStdin: false,
        Labels: labels,
        HostConfig: {
          // Its own internal network, with no way out and no neighbours: only the
          // platform is connected to it, so one workshop cannot reach another.
          NetworkMode: name,
          PublishAllPorts: false,
          PortBindings: {},
          ExtraHosts: [],
          // No host mounts of any kind. The work directory is a tmpfs-backed named
          // volume (the archive API cannot reach a plain tmpfs mount, and refuses
          // writes outside a volume when the root is read-only); its size is the
          // disk limit, and it is the only writable place besides /tmp.
          Binds: [],
          Mounts: [{ Type: 'volume', Source: volume, Target: workDir, VolumeOptions: { NoCopy: true } }],
          ReadonlyRootfs: true,
          Tmpfs: {
            '/tmp': 'rw,noexec,nosuid,nodev,size=64m,mode=1777',
          },
          // Memory (no swap, so the cap is real), CPU and process count.
          Memory: memory,
          MemorySwap: memory,
          NanoCpus: Math.floor(limits.cpus * 1e9),
          PidsLimit: Math.floor(limits.pids),
          // No capabilities, no privilege gain, no privileged mode.
          CapDrop: ['ALL'],
          CapAdd: [],
          SecurityOpt: ['no-new-privileges'],
          Privileged: false,
          // A real init as PID 1 reaps what the engine leaves behind.
          Init: true,
          RestartPolicy: { Name: 'no' },
        },
      };
      const diskOptions = `size=${Math.floor(limits.diskMb)}m,uid=${uid},gid=${gid},mode=0755,exec,nosuid,nodev`;
      await api.createVolume(volume, labels, { type: 'tmpfs', device: 'tmpfs', o: diskOptions });
      let id: string | undefined;
      let networkMade = false;
      try {
        await createNetwork(api, name, labels, options.subnetPool);
        networkMade = true;
        id = await api.create({ name, body });
        await api.start(id);
        const info = await api.inspect(id);
        if (info.State?.Running !== true) throw new Error(`workshop container did not stay running (${info.State?.Status ?? 'unknown'})`);
        await api.connectNetwork(name, platformContainer);
        const self = await api.inspect(platformContainer);
        const ip = self.NetworkSettings.Networks[name]?.IPAddress ?? '';
        if (ip === '') throw new Error('this program has no address on the workshop network');
        return new DockerWorkshop({ api, id, volume, network: name, platformContainer, platformAddress: `http://${ip}`, workDir, uid, gid, maxOutputBytes });
      } catch (error) {
        if (id !== undefined) await api.remove(id).catch(() => undefined);
        if (networkMade) {
          await api.disconnectNetwork(name, platformContainer).catch(() => undefined);
          await api.removeNetwork(name).catch(() => undefined);
        }
        await api.removeVolume(volume).catch(() => undefined);
        throw error;
      }
    },

    async sweep(sweepOptions: SweepOptions = {}): Promise<number> {
      const rows = await api.list([`${WORKSHOP_LABEL}=true`, `${OWNER_LABEL}=${owner}`]);
      const cutoff = Date.now() - (sweepOptions.olderThanMs ?? 0);
      let removed = 0;
      for (const row of rows) {
        if (row.created > cutoff) continue;
        await api.remove(row.id);
        await api.removeVolume(row.name);
        removed++;
      }
      // Networks (and with them the platform's connection) that outlived their workshop.
      for (const net of await api.listNetworks([`${WORKSHOP_LABEL}=true`, `${OWNER_LABEL}=${owner}`])) {
        if (Date.parse(net.Created ?? '') > cutoff) continue;
        await api.disconnectNetwork(net.Name, platformContainer);
        await api.removeNetwork(net.Name).catch((error: unknown) => {
          if (!(error instanceof DockerError && error.status === 403)) throw error;
        });
      }
      // A volume whose container was never made (a crash between the two calls).
      for (const orphan of await api.listVolumes([`${WORKSHOP_LABEL}=true`, `${OWNER_LABEL}=${owner}`])) {
        await api.removeVolume(orphan).catch((error: unknown) => {
          if (!(error instanceof DockerError && error.status === 409)) throw error;
        });
      }
      return removed;
    },
  };
}
