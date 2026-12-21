// A local stand-in for the E2B SDK port (src/modules/studio/infra/workshop/e2b/port.ts), for tests
// that must not touch the network or the E2B account. A "box" is a set of REAL processes on
// this machine (run them in a Linux container, like every test), started the way E2B starts a
// command (`/bin/sh -c <command>`), with real files, so the provider's own logic (the timeout
// wrapper, the group kill, lstat, the janitor) is tested against real behaviour. It records what
// the provider asked for, so a test can say that no secret, no public traffic and no internet
// went where they must not.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { BoxCreateOptions, BoxRunOptions, BoxRunResult, BoxSummary, E2bBox, E2bSdk } from '../../src/modules/studio/infra/workshop/e2b/port.ts';

export const FAKE_TRAFFIC_TOKEN = 'fake-traffic-token';

function cap(limit: number): { add(chunk: Buffer): void; text(): string } {
  const parts: Buffer[] = [];
  let size = 0;
  let cut = false;
  return {
    add(chunk) {
      if (cut) return;
      const room = limit - size;
      if (chunk.byteLength <= room) {
        parts.push(chunk);
        size += chunk.byteLength;
        return;
      }
      parts.push(chunk.subarray(0, Math.max(0, room)));
      cut = true;
    },
    text: () => Buffer.concat(parts).toString('utf8') + (cut ? '\n[output truncated]' : ''),
  };
}

export class FakeBox implements E2bBox {
  readonly id: string;
  readonly trafficToken = FAKE_TRAFFIC_TOKEN;
  readonly options: BoxCreateOptions;
  readonly startedAt: Date;
  alive = true;
  readonly commands: string[] = [];
  private readonly children = new Set<ChildProcess>();

  constructor(id: string, options: BoxCreateOptions, startedAt: Date) {
    this.id = id;
    this.options = options;
    this.startedAt = startedAt;
    // The template has its work directory (the provider sets HOME to it).
    const home = options.env['HOME'];
    if (home !== undefined) mkdirSync(home, { recursive: true });
  }

  private ensureAlive(): void {
    if (!this.alive) throw new Error(`sandbox ${this.id} is not running (it was killed)`);
  }

  run(command: string, run: BoxRunOptions): Promise<BoxRunResult> {
    this.ensureAlive();
    this.commands.push(command);
    const env = { PATH: process.env['PATH'] ?? '', ...this.options.env, ...run.env };
    const child = spawn('/bin/sh', ['-c', command], {
      cwd: run.cwd ?? this.options.env['HOME'],
      env,
      detached: run.background === true,
      stdio: ['ignore', run.background === true ? 'ignore' : 'pipe', run.background === true ? 'ignore' : 'pipe'],
    });
    this.children.add(child);
    child.once('exit', () => { this.children.delete(child); });
    if (child.pid !== undefined) run.onPid?.(child.pid);
    if (run.background === true) {
      child.unref();
      return Promise.resolve({ exitCode: undefined, stdout: '', stderr: '', deadlineHit: false });
    }
    const out = cap(run.maxOutputBytes);
    const err = cap(run.maxOutputBytes);
    child.stdout?.on('data', (chunk: Buffer) => { out.add(chunk); });
    child.stderr?.on('data', (chunk: Buffer) => { err.add(chunk); });
    return new Promise((resolve, reject) => {
      let deadlineHit = false;
      const timer = run.deadlineMs > 0 ? setTimeout(() => { deadlineHit = true; child.kill('SIGKILL'); }, run.deadlineMs) : undefined;
      const onAbort = (): void => {
        child.kill('SIGKILL');
        reject(run.signal?.reason instanceof Error ? run.signal.reason : new Error('the command was aborted'));
      };
      run.signal?.addEventListener('abort', onAbort, { once: true });
      child.once('close', (code) => {
        if (timer !== undefined) clearTimeout(timer);
        run.signal?.removeEventListener('abort', onAbort);
        resolve({ exitCode: deadlineHit || code === null ? undefined : code, stdout: out.text(), stderr: err.text(), deadlineHit });
      });
    });
  }

  async readFile(path: string): Promise<Uint8Array> {
    this.ensureAlive();
    return new Uint8Array(await readFile(path));
  }

  async writeFile(path: string, bytes: Uint8Array): Promise<void> {
    this.ensureAlive();
    mkdirSync(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }

  urlFor(port: number): string {
    return `http://127.0.0.1:${String(port)}`;
  }

  kill(): Promise<void> {
    this.alive = false;
    for (const child of this.children) {
      for (const target of [-(child.pid ?? 0), child.pid ?? 0]) {
        try {
          if (target !== 0) process.kill(target, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
    }
    this.children.clear();
    return Promise.resolve();
  }
}

export class FakeE2b implements E2bSdk {
  readonly boxes = new Map<string, FakeBox>();
  /** Every create call, in order. */
  readonly created: BoxCreateOptions[] = [];
  /** Every kill by id, in order. */
  readonly killed: string[] = [];
  /** The clock `startedAt` is read from. */
  now = (): number => Date.now();
  private counter = 0;
  /** Directories to remove with `dispose`. */
  private readonly dirs = new Set<string>();

  create(options: BoxCreateOptions): Promise<E2bBox> {
    this.counter += 1;
    this.created.push(options);
    const home = options.env['HOME'];
    if (home !== undefined) this.dirs.add(home);
    const box = new FakeBox(`fake-sbx-${String(this.counter)}`, options, new Date(this.now()));
    this.boxes.set(box.id, box);
    return Promise.resolve(box);
  }

  list(metadata: Readonly<Record<string, string>>): Promise<readonly BoxSummary[]> {
    const wanted = Object.entries(metadata);
    return Promise.resolve(
      [...this.boxes.values()]
        .filter((box) => box.alive && wanted.every(([key, value]) => box.options.metadata[key] === value))
        .map((box) => ({ id: box.id, startedAt: box.startedAt, metadata: box.options.metadata })),
    );
  }

  async kill(id: string): Promise<void> {
    this.killed.push(id);
    await this.boxes.get(id)?.kill();
  }

  /** The box of a workshop, for a test that looks at what was asked of it. */
  box(id: string): FakeBox {
    const box = this.boxes.get(id);
    if (box === undefined) throw new Error(`no fake sandbox ${id}`);
    return box;
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.boxes.values()].map((box) => box.kill()));
    for (const dir of this.dirs) rmSync(dir, { recursive: true, force: true });
  }
}
