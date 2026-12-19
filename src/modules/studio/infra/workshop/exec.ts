// Running one program in a workshop through the Docker exec API, with a real
// timeout and abort: the Engine API cannot signal an exec, so the program runs
// under a one-line `sh` wrapper that records its pid, and a second exec kills
// that pid and all its descendants (found through /proc, no tools needed).
import { randomBytes } from 'node:crypto';
import type { ExecOptions, ExecResult } from '../../domain/workshop.ts';
import type { DockerApi, DockerResponse } from './docker-api.ts';

export interface ExecContext {
  readonly api: DockerApi;
  readonly containerId: string;
  readonly workDir: string;
  readonly maxOutputBytes: number;
}

const WRAPPER = 'echo $$ > "$0"; exec "$@"';

const KILL_TREE = `
f="$0"; [ -r "$f" ] || exit 0
root=$(cat "$f"); [ -n "$root" ] || exit 0
all="$root"; grow=1
while [ "$grow" = 1 ]; do
  grow=0
  for s in /proc/[0-9]*/status; do
    p=\${s#/proc/}; p=\${p%/status}
    case " $all " in *" $p "*) continue;; esac
    pp=""
    while read -r k v; do if [ "$k" = "PPid:" ]; then pp=$v; break; fi; done < "$s" 2>/dev/null
    case " $all " in *" $pp "*) all="$all $p"; grow=1;; esac
  done
done
kill -KILL $all 2>/dev/null
exit 0
`;

function envList(env: Readonly<Record<string, string>> | undefined): string[] {
  return Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`);
}

interface Collected {
  stdout: string;
  stderr: string;
}

/** Splits Docker's multiplexed stream (8-byte frames) into stdout and stderr, capped. */
async function demux(response: DockerResponse, cap: number, into: Collected): Promise<void> {
  const out = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  const sizes = { stdout: 0, stderr: 0 };
  let pending = Buffer.alloc(0);
  const emit = (which: 'stdout' | 'stderr', bytes: Buffer): void => {
    const room = cap - sizes[which];
    if (room <= 0) return;
    const part = bytes.subarray(0, room);
    sizes[which] += part.byteLength;
    into[which] += out[which].decode(part, { stream: true });
    if (part.byteLength < bytes.byteLength) into[which] += '\n[output truncated]';
  };
  for await (const chunk of response.body) {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      if (pending.byteLength < 8) break;
      const length = pending.readUInt32BE(4);
      if (pending.byteLength < 8 + length) break;
      const type = pending.readUInt8(0);
      const payload = pending.subarray(8, 8 + length);
      if (type === 1) emit('stdout', payload);
      else if (type === 2) emit('stderr', payload);
      pending = pending.subarray(8 + length);
    }
  }
}

async function exitCodeOf(api: DockerApi, execId: string): Promise<number | undefined> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const info = await api.inspectExec(execId);
    if (!info.running) return info.exitCode;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return undefined;
}

async function killTree(ctx: ExecContext, pidFile: string): Promise<boolean> {
  try {
    const id = await ctx.api.createExec(ctx.containerId, {
      Cmd: ['sh', '-c', KILL_TREE, pidFile],
      AttachStdout: true,
      AttachStderr: true,
    });
    const response = await ctx.api.startExec(id);
    await demux(response, 4096, { stdout: '', stderr: '' });
    return (await exitCodeOf(ctx.api, id)) === 0;
  } catch {
    // A workshop at its process limit cannot even start the killer.
    return false;
  }
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error('the command was aborted');
  error.name = 'AbortError';
  return error;
}

export async function runExec(ctx: ExecContext, argv: readonly string[], options: ExecOptions = {}): Promise<ExecResult> {
  if (argv.length === 0) throw new Error('exec needs a program to run');
  if (options.signal?.aborted === true) throw abortError(options.signal);
  const spec = {
    AttachStdout: true,
    AttachStderr: true,
    WorkingDir: options.cwd ?? ctx.workDir,
    Env: envList(options.env),
  };

  if (options.background === true) {
    const id = await ctx.api.createExec(ctx.containerId, { ...spec, AttachStdout: false, AttachStderr: false, Cmd: [...argv] });
    await ctx.api.startExecDetached(id);
    return { exitCode: undefined, stdout: '', stderr: '' };
  }

  const pidFile = `/tmp/.exec-${randomBytes(8).toString('hex')}.pid`;
  const id = await ctx.api.createExec(ctx.containerId, { ...spec, Cmd: ['sh', '-c', WRAPPER, pidFile, ...argv] });
  const response = await ctx.api.startExec(id);
  const collected: Collected = { stdout: '', stderr: '' };
  const state = { finished: false };
  const reading = demux(response, ctx.maxOutputBytes, collected).finally(() => {
    state.finished = true;
  });

  let stoppedBy: 'timeout' | 'abort' | undefined;
  const stop = async (reason: 'timeout' | 'abort'): Promise<void> => {
    stoppedBy ??= reason;
    for (let attempt = 0; attempt < 3 && !state.finished; attempt++) {
      await killTree(ctx, pidFile);
      await Promise.race([reading.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 1500))]);
    }
    if (!state.finished) {
      // The killer could not run (process limit) or the program is out of reach:
      // the workshop is no longer trustworthy, so it goes whole.
      await ctx.api.killContainer(ctx.containerId);
      response.destroy();
    }
  };

  const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => { void stop('timeout').catch(() => undefined); }, options.timeoutMs);
  const onAbort = (): void => { void stop('abort').catch(() => undefined); };
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await reading.catch((error: unknown) => {
      if (stoppedBy === undefined) throw error;
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
  if (stoppedBy === 'abort' && options.signal !== undefined) throw abortError(options.signal);
  if (stoppedBy === 'timeout') return { exitCode: undefined, ...collected };
  return { exitCode: await exitCodeOf(ctx.api, id), ...collected };
}
