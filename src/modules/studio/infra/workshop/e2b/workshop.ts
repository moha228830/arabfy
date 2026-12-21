// One E2B sandbox as a Workshop (spec §12.3, §5.4). It does what the Docker workshop does,
// through the SDK port: argv exec under a real timeout and abort, files in and out with a
// byte limit, a walk that never follows a link, and a kill that leaves nothing.
import { posix } from 'node:path';
import type { ExecOptions, ExecResult, Workshop, WorkshopEntry } from '../../../domain/workshop.ts';
import type { E2bBox } from './port.ts';
import { killGroupCommand, parseWalk, plainCommand, quote, timedCommand, wasTimedOut, WALK_COMMAND } from './shell.ts';

export interface E2bWorkshopDeps {
  readonly box: E2bBox;
  readonly workDir: string;
  readonly maxOutputBytes: number;
  /** The longest any one exec may run, when the caller names no limit. */
  readonly maxExecMs: number;
  /** Absent for a workshop that must not reach the platform at all (extraction). */
  readonly platformAddress?: string;
  readonly doors?: { readonly relayUrl: string; readonly toolsUrl: string };
  /** Time the SDK's own deadline gets beyond the program's, so the program's limit speaks first. */
  readonly graceMs?: number;
}

const GRACE_MS = 15_000;
/** One walked entry costs at most a long path and the type and size around it. */
const WALK_ENTRY_BYTES = 4096 + 32;
const TRAFFIC_HEADER = 'e2b-traffic-access-token';

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error('the command was aborted');
  error.name = 'AbortError';
  return error;
}

export class E2bWorkshop implements Workshop {
  readonly id: string;
  readonly platformAddress: string;
  readonly doors?: { readonly relayUrl: string; readonly toolsUrl: string };
  readonly reachHeaders: Readonly<Record<string, string>>;
  private readonly deps: E2bWorkshopDeps;
  private killed = false;

  constructor(deps: E2bWorkshopDeps) {
    this.deps = deps;
    this.id = deps.box.id;
    this.platformAddress = deps.platformAddress ?? '';
    if (deps.doors !== undefined) this.doors = deps.doors;
    this.reachHeaders = deps.box.trafficToken === undefined ? {} : { [TRAFFIC_HEADER]: deps.box.trafficToken };
  }

  private alive(): void {
    if (this.killed) throw new Error(`workshop ${this.id.slice(0, 12)} has been killed`);
  }

  private absolute(path: string): string {
    if (!path.startsWith('/') || path.includes('\0')) throw new Error(`workshop paths must be absolute: ${path}`);
    return posix.normalize(path);
  }

  async exec(argv: readonly string[], options: ExecOptions = {}): Promise<ExecResult> {
    this.alive();
    const { box, workDir, maxOutputBytes } = this.deps;
    if (options.signal?.aborted === true) throw abortError(options.signal);
    const common = { cwd: options.cwd ?? workDir, ...(options.env === undefined ? {} : { env: options.env }), maxOutputBytes };
    if (options.background === true) {
      await box.run(plainCommand(argv), { ...common, background: true, deadlineMs: 0 });
      return { exitCode: undefined, stdout: '', stderr: '' };
    }
    const limit = options.timeoutMs ?? this.deps.maxExecMs;
    const started = Date.now();
    let pid: number | undefined;
    let aborted = false;
    const onAbort = (): void => {
      aborted = true;
      if (pid !== undefined) void this.killGroup(pid);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const run = await box.run(timedCommand(argv, limit), {
        ...common,
        deadlineMs: limit + (this.deps.graceMs ?? GRACE_MS),
        onPid: (value) => {
          pid = value;
          if (aborted) void this.killGroup(value);
        },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      if (aborted && options.signal !== undefined) throw abortError(options.signal);
      if (run.deadlineHit) {
        if (pid !== undefined) await this.killGroup(pid);
        return { exitCode: undefined, stdout: run.stdout, stderr: run.stderr };
      }
      if (wasTimedOut(run.exitCode, Date.now() - started, limit)) return { exitCode: undefined, stdout: run.stdout, stderr: run.stderr };
      return { exitCode: run.exitCode, stdout: run.stdout, stderr: run.stderr };
    } catch (error) {
      if (aborted && options.signal !== undefined) throw abortError(options.signal);
      throw error;
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  private async killGroup(pid: number): Promise<void> {
    await this.deps.box.run(killGroupCommand(pid), { deadlineMs: 10_000, maxOutputBytes: 1024 }).catch(() => undefined);
  }

  private async sh(script: string, maxOutputBytes = 64 * 1024): Promise<ExecResult> {
    const run = await this.deps.box.run(`exec sh -c ${quote(script)}`, { cwd: this.deps.workDir, deadlineMs: 60_000, maxOutputBytes });
    return { exitCode: run.exitCode, stdout: run.stdout, stderr: run.stderr };
  }

  async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    this.alive();
    const full = this.absolute(path);
    if (posix.basename(full) === '' || full === '/') throw new Error(`not a file path: ${path}`);
    const made = await this.sh(`mkdir -p ${quote(posix.dirname(full))}`);
    if (made.exitCode !== 0) throw new Error(`cannot create ${posix.dirname(full)}: ${made.stderr.trim()}`);
    await this.deps.box.writeFile(full, typeof content === 'string' ? new TextEncoder().encode(content) : content);
  }

  async readFile(path: string, maxBytes: number): Promise<Uint8Array> {
    this.alive();
    const full = this.absolute(path);
    // lstat, not stat: a link is not a regular file, and the size is known before one byte moves.
    const probe = await this.sh(`stat -c '%F|%s' -- ${quote(full)}`);
    if (probe.exitCode !== 0) throw new Error(`${path} is empty or missing`);
    const [type = '', size = '0'] = probe.stdout.trim().split('|');
    if (!type.startsWith('regular')) throw new Error(`${path} is not a regular file (${type})`);
    if (Number(size) > maxBytes) throw new Error(`${path} is larger than ${String(maxBytes)} bytes`);
    const bytes = await this.deps.box.readFile(full);
    if (bytes.byteLength > maxBytes) throw new Error(`${path} is larger than ${String(maxBytes)} bytes`);
    return bytes;
  }

  async walk(root: string, maxEntries: number): Promise<readonly WorkshopEntry[]> {
    this.alive();
    const full = this.absolute(root);
    const run = await this.sh(WALK_COMMAND(full), (maxEntries + 1) * WALK_ENTRY_BYTES);
    if (run.exitCode === 3) throw new Error(`${root} is not a directory`);
    if (run.exitCode !== 0) throw new Error(`cannot walk ${root}: ${run.stderr.trim()}`);
    const entries = parseWalk(run.stdout);
    if (entries.length > maxEntries) throw new Error(`${root} has more than ${String(maxEntries)} entries`);
    return entries;
  }

  urlFor(port: number): Promise<string> {
    return Promise.resolve().then(() => {
      this.alive();
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`bad port ${String(port)}`);
      return this.deps.box.urlFor(port);
    });
  }

  async kill(): Promise<void> {
    this.killed = true;
    await this.deps.box.kill();
  }
}
