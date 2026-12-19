// One local Docker container as a Workshop (spec §12.3). Files move through the
// archive API, so nothing in the container has to cooperate: a tar header
// says what an entry is (file, directory, symlink) without following it.
import { posix } from 'node:path';
import type { ExecOptions, ExecResult, Workshop, WorkshopEntry } from '../../domain/workshop.ts';
import type { DockerApi } from './docker-api.ts';
import { runExec } from './exec.ts';
import { readTar, tarFile } from './tar.ts';

export interface DockerWorkshopDeps {
  readonly api: DockerApi;
  readonly id: string;
  readonly volume: string;
  /** This workshop's own internal network. */
  readonly network: string;
  /** The platform's own container, connected to that network. */
  readonly platformContainer: string;
  readonly platformAddress: string;
  readonly workDir: string;
  readonly uid: number;
  readonly gid: number;
  readonly maxOutputBytes: number;
}

const encoder = new TextEncoder();

export class DockerWorkshop implements Workshop {
  readonly id: string;
  readonly platformAddress: string;
  private readonly deps: DockerWorkshopDeps;
  private killed = false;

  constructor(deps: DockerWorkshopDeps) {
    this.deps = deps;
    this.id = deps.id;
    this.platformAddress = deps.platformAddress;
  }

  private alive(): void {
    if (this.killed) throw new Error(`workshop ${this.id.slice(0, 12)} has been killed`);
  }

  private absolute(path: string): string {
    if (!path.startsWith('/') || path.includes('\0')) throw new Error(`workshop paths must be absolute: ${path}`);
    return posix.normalize(path);
  }

  async exec(argv: readonly string[], options?: ExecOptions): Promise<ExecResult> {
    this.alive();
    const { api, id, workDir, maxOutputBytes } = this.deps;
    return runExec({ api, containerId: id, workDir, maxOutputBytes }, argv, options);
  }

  async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    this.alive();
    const full = this.absolute(path);
    const directory = posix.dirname(full);
    const name = posix.basename(full);
    if (name === '' || name === '/') throw new Error(`not a file path: ${path}`);
    const made = await this.exec(['mkdir', '-p', directory]);
    if (made.exitCode !== 0) throw new Error(`cannot create ${directory}: ${made.stderr.trim()}`);
    const bytes = typeof content === 'string' ? encoder.encode(content) : content;
    const { uid, gid } = this.deps;
    await this.deps.api.putArchive(this.id, directory, tarFile(name, bytes, { uid, gid, mode: 0o644 }));
  }

  async readFile(path: string, maxBytes: number): Promise<Uint8Array> {
    this.alive();
    const full = this.absolute(path);
    const response = await this.deps.api.getArchive(this.id, full);
    const parts: Uint8Array[] = [];
    let total = 0;
    let seenEntry = false;
    try {
      for await (const item of readTar(response.body)) {
        if (item.kind === 'entry') {
          if (seenEntry) throw new Error(`${path} is not a single file`);
          seenEntry = true;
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
    if (!seenEntry) throw new Error(`${path} is empty or missing`);
    return Uint8Array.from(Buffer.concat(parts));
  }

  async walk(root: string, maxEntries: number): Promise<readonly WorkshopEntry[]> {
    this.alive();
    const full = this.absolute(root);
    const base = posix.basename(full);
    const response = await this.deps.api.getArchive(this.id, full);
    const out: WorkshopEntry[] = [];
    let first = true;
    try {
      for await (const item of readTar(response.body)) {
        if (item.kind !== 'entry') continue;
        const { entry } = item;
        if (first) {
          first = false;
          if (entry.kind !== 'dir') throw new Error(`${root} is not a directory (${entry.kind})`);
          continue;
        }
        const prefix = `${base}/`;
        if (!entry.path.startsWith(prefix)) throw new Error(`unexpected archive path "${entry.path}" under ${root}`);
        if (out.length >= maxEntries) throw new Error(`${root} has more than ${maxEntries} entries`);
        out.push({ path: entry.path.slice(prefix.length), kind: entry.kind, size: entry.kind === 'file' ? entry.size : 0 });
      }
    } finally {
      response.destroy();
    }
    return out;
  }

  async urlFor(port: number): Promise<string> {
    this.alive();
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`bad port ${port}`);
    const info = await this.deps.api.inspect(this.id);
    const ip = info.NetworkSettings.Networks[this.deps.network]?.IPAddress ?? '';
    if (ip === '') throw new Error(`workshop ${this.id.slice(0, 12)} has no address on ${this.deps.network}`);
    return `http://${ip}:${port}`;
  }

  async kill(): Promise<void> {
    this.killed = true;
    const { api } = this.deps;
    await api.remove(this.id);
    await api.disconnectNetwork(this.deps.network, this.deps.platformContainer);
    await api.removeNetwork(this.deps.network);
    await api.removeVolume(this.deps.volume);
  }
}
