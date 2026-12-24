// The real E2B SDK behind the port (port.ts). This is the only file that imports `e2b`.
// It is thin on purpose: every decision (limits, kill, the janitor) is the provider's,
// where a fake SDK tests it. This file is checked by the type-checker and by the one
// real-E2B smoke test (test/studio/e2b-smoke.test.ts, skipped without a key).
import { CommandExitError, NotFoundError, Sandbox, TimeoutError, type CommandHandle, type SandboxOpts } from 'e2b';
import type { E2bFault } from './guarded-sdk.ts';
import type { BoxCreateOptions, BoxRunOptions, BoxRunResult, BoxSummary, E2bBox, E2bSdk } from './port.ts';

const MAX_LIST_PAGES = 50;

/** A box that is not there and a command that failed are the request's doing: they do not say E2B is unwell (the breaker). */
export const isE2bFault: E2bFault = (error) => !(error instanceof NotFoundError || error instanceof CommandExitError);

/** Keeps at most `cap` bytes, with a note when more came. */
function capped(cap: number): { add(chunk: string): void; text(): string } {
  let text = '';
  let size = 0;
  let cut = false;
  return {
    add(chunk) {
      if (cut) return;
      const room = cap - size;
      const bytes = Buffer.byteLength(chunk);
      if (bytes <= room) {
        text += chunk;
        size += bytes;
        return;
      }
      text += Buffer.from(chunk).subarray(0, Math.max(0, room)).toString('utf8');
      cut = true;
    },
    text: () => (cut ? `${text}\n[output truncated]` : text),
  };
}

class RealBox implements E2bBox {
  readonly id: string;
  readonly trafficToken: string | undefined;
  private readonly sandbox: Sandbox;

  constructor(sandbox: Sandbox) {
    this.sandbox = sandbox;
    this.id = sandbox.sandboxId;
    this.trafficToken = sandbox.trafficAccessToken;
  }

  async run(command: string, options: BoxRunOptions): Promise<BoxRunResult> {
    const out = capped(options.maxOutputBytes);
    const err = capped(options.maxOutputBytes);
    // Always started in the background: the process id is known at once, and the call can be abandoned on an abort.
    const handle: CommandHandle<undefined> = await this.sandbox.commands.run(command, {
      background: true,
      shell: ['/bin/sh', '-c'],
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { envs: { ...options.env } }),
      timeoutMs: options.background === true ? 0 : options.deadlineMs,
      retainOutput: false,
      onStdout: (data) => { out.add(data); },
      onStderr: (data) => { err.add(data); },
    });
    options.onPid?.(handle.pid);
    if (options.background === true) return { exitCode: undefined, stdout: '', stderr: '', deadlineHit: false };
    const aborted = new Promise<never>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => {
        void handle.kill().catch(() => undefined);
        reject(options.signal?.reason instanceof Error ? options.signal.reason : new Error('the command was aborted'));
      }, { once: true });
    });
    aborted.catch(() => undefined);
    try {
      const done = await Promise.race([handle.wait(), aborted]);
      return { exitCode: done.exitCode, stdout: out.text(), stderr: err.text(), deadlineHit: false };
    } catch (error) {
      if (error instanceof CommandExitError) return { exitCode: error.exitCode, stdout: out.text(), stderr: err.text(), deadlineHit: false };
      if (error instanceof TimeoutError) return { exitCode: undefined, stdout: out.text(), stderr: err.text(), deadlineHit: true };
      throw error;
    }
  }

  async readFile(path: string): Promise<Uint8Array> {
    return this.sandbox.files.read(path, { format: 'bytes' });
  }

  async writeFile(path: string, bytes: Uint8Array): Promise<void> {
    await this.sandbox.files.write(path, new Uint8Array(bytes).buffer);
  }

  urlFor(port: number): string {
    return `https://${this.sandbox.getHost(port)}`;
  }

  async kill(): Promise<void> {
    // A sandbox that is already gone answers false, and that is a success here.
    await this.sandbox.kill().catch((error: unknown) => {
      if (!(error instanceof NotFoundError)) throw error;
    });
  }
}

export interface RealSdkOptions {
  readonly apiKey: string;
}

export function createRealE2bSdk(options: RealSdkOptions): E2bSdk {
  return {
    async create(create: BoxCreateOptions): Promise<E2bBox> {
      const opts: SandboxOpts = {
        apiKey: options.apiKey,
        timeoutMs: create.lifetimeMs,
        metadata: { ...create.metadata },
        envs: { ...create.env },
        lifecycle: { onTimeout: 'kill' },
        // `allowInternetAccess: false` is the same as denying 0.0.0.0/0, so it is not combined with the ranges.
        ...(create.internet ? { network: { allowPublicTraffic: create.publicTraffic, denyOut: [...create.denyOut] } } : { allowInternetAccess: false, network: { allowPublicTraffic: create.publicTraffic } }),
      };
      return new RealBox(await Sandbox.create(create.template, opts));
    },

    async list(metadata): Promise<readonly BoxSummary[]> {
      const found: BoxSummary[] = [];
      const pages = Sandbox.list({ apiKey: options.apiKey, query: { metadata: { ...metadata }, state: ['running', 'paused'] } });
      for (let page = 0; pages.hasNext && page < MAX_LIST_PAGES; page++) {
        for (const info of await pages.nextItems()) found.push({ id: info.sandboxId, startedAt: info.startedAt, metadata: info.metadata });
      }
      return found;
    },

    async kill(id): Promise<void> {
      await Sandbox.kill(id, { apiKey: options.apiKey });
    },
  };
}
