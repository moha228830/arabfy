// The extraction workshop (spec §12.5): a throwaway container with NO network at
// all (Docker network mode "none": its only interface is loopback), no
// capabilities, a read-only root, and a small tmpfs to work in. It is not the
// build workshop: that one has a private network with two doors in it, and
// extraction must have neither. A merchant's file is copied in, one program reads
// it, the result is copied out, and the whole container is removed.
//
// It is built on the same Docker client as the build workshop provider and
// reuses its exec (with a real timeout), tar and archive helpers, but does not go
// through that provider, which always creates a network (see the report).
import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import type { ExecOptions, ExecResult } from '../../domain/workshop.ts';
import { createDockerApi } from '../workshop/docker-api.ts';
import type { DockerApi } from '../workshop/docker-api.ts';
import { runExec } from '../workshop/exec.ts';
import { readTar, tarFile } from '../workshop/tar.ts';

export const EXTRACT_WORKSHOP_LABEL = 'arabfy.extract';
export const EXTRACT_OWNER_LABEL = 'arabfy.extract.owner';

export interface ExtractWorkshop {
  readonly id: string;
  exec(argv: readonly string[], options?: ExecOptions): Promise<ExecResult>;
  /** Writes one file directly under the work directory. */
  writeFile(path: string, content: Uint8Array): Promise<void>;
  /** Reads at most maxBytes; longer content is an error, not a truncation. */
  readFile(path: string, maxBytes: number): Promise<Uint8Array>;
  /** Removes the container and its volume. Idempotent. */
  kill(): Promise<void>;
}

export interface ExtractWorkshopFactory {
  create(): Promise<ExtractWorkshop>;
  /** The janitor: force-removes this owner's leftover extraction workshops. Returns how many. */
  sweep(): Promise<number>;
}

export interface ExtractWorkshopOptions {
  /** The extraction image (docker/extract), a different one from the build workshop's. */
  readonly image: string;
  readonly socketPath?: string;
  readonly owner?: string;
  readonly uid?: number;
  readonly gid?: number;
  readonly workDir?: string;
  readonly memoryMb?: number;
  readonly pids?: number;
  readonly diskMb?: number;
  readonly maxOutputBytes?: number;
}


class NoNetworkWorkshop implements ExtractWorkshop {
  readonly id: string;
  private readonly api: DockerApi;
  private readonly volume: string;
  private readonly workDir: string;
  private readonly owner: { readonly uid: number; readonly gid: number };
  private readonly maxOutputBytes: number;
  private killed = false;

  constructor(api: DockerApi, id: string, volume: string, workDir: string, owner: { readonly uid: number; readonly gid: number }, maxOutputBytes: number) {
    this.api = api;
    this.id = id;
    this.volume = volume;
    this.workDir = workDir;
    this.owner = owner;
    this.maxOutputBytes = maxOutputBytes;
  }

  private alive(): void {
    if (this.killed) throw new Error(`extraction workshop ${this.id.slice(0, 12)} has been killed`);
  }

  private inWorkDir(path: string): string {
    const full = posix.normalize(path);
    if (posix.dirname(full) !== this.workDir || posix.basename(full) === '') throw new Error(`extraction files live directly in ${this.workDir}: ${path}`);
    return full;
  }

  exec(argv: readonly string[], options?: ExecOptions): Promise<ExecResult> {
    this.alive();
    return runExec({ api: this.api, containerId: this.id, workDir: this.workDir, maxOutputBytes: this.maxOutputBytes }, argv, options);
  }

  async writeFile(path: string, content: Uint8Array): Promise<void> {
    this.alive();
    const full = this.inWorkDir(path);
    await this.api.putArchive(this.id, this.workDir, tarFile(posix.basename(full), content, { uid: this.owner.uid, gid: this.owner.gid, mode: 0o644 }));
  }

  async readFile(path: string, maxBytes: number): Promise<Uint8Array> {
    this.alive();
    const full = this.inWorkDir(path);
    const response = await this.api.getArchive(this.id, full);
    const parts: Uint8Array[] = [];
    let total = 0;
    let seen = false;
    try {
      for await (const item of readTar(response.body)) {
        if (item.kind === 'entry') {
          if (seen) throw new Error(`${path} is not a single file`);
          seen = true;
          if (item.entry.kind !== 'file') throw new Error(`${path} is not a regular file (${item.entry.kind})`);
          if (item.entry.size > maxBytes) throw new Error(`${path} is larger than ${maxBytes} bytes`);
        } else {
          total += item.bytes.byteLength;
          if (total > maxBytes) throw new Error(`${path} is larger than ${maxBytes} bytes`);
          parts.push(item.bytes);
        }
      }
    } finally {
      response.destroy();
    }
    if (!seen) throw new Error(`${path} is missing`);
    return Uint8Array.from(Buffer.concat(parts));
  }

  async kill(): Promise<void> {
    this.killed = true;
    await this.api.remove(this.id);
    await this.api.removeVolume(this.volume);
  }
}

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 24);

export function createExtractWorkshopFactory(options: ExtractWorkshopOptions, api: DockerApi = createDockerApi({ socketPath: options.socketPath ?? '/var/run/docker.sock' })): ExtractWorkshopFactory {
  const owner = options.owner ?? 'arabfy';
  const uid = options.uid ?? 1000;
  const gid = options.gid ?? 1000;
  const workDir = options.workDir ?? '/work';
  const memory = Math.floor((options.memoryMb ?? 1024) * 1024 * 1024);
  const labelsFor = (): Record<string, string> => ({ [EXTRACT_WORKSHOP_LABEL]: 'true', [EXTRACT_OWNER_LABEL]: owner });

  return {
    async create(): Promise<ExtractWorkshop> {
      if (!(await api.imageExists(options.image))) throw new Error(`extraction image "${options.image}" is not on this machine; build it from docker/extract first`);
      const name = `arabfy-ex-${slug(owner)}-${randomBytes(6).toString('hex')}`;
      const labels = labelsFor();
      const diskOptions = `size=${Math.floor(options.diskMb ?? 128)}m,uid=${uid},gid=${gid},mode=0755,noexec,nosuid,nodev`;
      await api.createVolume(name, labels, { type: 'tmpfs', device: 'tmpfs', o: diskOptions });
      let id: string | undefined;
      try {
        id = await api.create({
          name,
          body: {
            Image: options.image,
            User: `${uid}:${gid}`,
            Cmd: ['sleep', 'infinity'],
            WorkingDir: workDir,
            Env: [`HOME=${workDir}`, 'TMPDIR=/tmp'],
            NetworkDisabled: true,
            Tty: false,
            OpenStdin: false,
            Labels: labels,
            HostConfig: {
              // No network at all: loopback only. Not a private network with the platform on it.
              NetworkMode: 'none',
              PublishAllPorts: false,
              PortBindings: {},
              ExtraHosts: [],
              Binds: [],
              Mounts: [{ Type: 'volume', Source: name, Target: workDir, VolumeOptions: { NoCopy: true } }],
              ReadonlyRootfs: true,
              Tmpfs: { '/tmp': 'rw,noexec,nosuid,nodev,size=32m,mode=1777' },
              Memory: memory,
              MemorySwap: memory,
              NanoCpus: 1e9,
              PidsLimit: options.pids ?? 64,
              CapDrop: ['ALL'],
              CapAdd: [],
              SecurityOpt: ['no-new-privileges'],
              Privileged: false,
              Init: true,
              RestartPolicy: { Name: 'no' },
            },
          },
        });
        await api.start(id);
        const info = await api.inspect(id);
        if (info.State?.Running !== true) throw new Error(`extraction workshop did not stay running (${info.State?.Status ?? 'unknown'})`);
        return new NoNetworkWorkshop(api, id, name, workDir, { uid, gid }, options.maxOutputBytes ?? 1024 * 1024);
      } catch (error) {
        if (id !== undefined) await api.remove(id).catch(() => undefined);
        await api.removeVolume(name).catch(() => undefined);
        throw error;
      }
    },

    async sweep(): Promise<number> {
      const filter = [`${EXTRACT_WORKSHOP_LABEL}=true`, `${EXTRACT_OWNER_LABEL}=${owner}`];
      const rows = await api.list(filter);
      for (const row of rows) {
        await api.remove(row.id);
        await api.removeVolume(row.name);
      }
      for (const orphan of await api.listVolumes(filter)) await api.removeVolume(orphan);
      return rows.length;
    },
  };
}

